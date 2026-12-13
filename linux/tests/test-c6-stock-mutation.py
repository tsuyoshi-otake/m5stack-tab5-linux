#!/usr/bin/env python3
"""Execute production shell/Python functions against fake hardware inputs.

No sysfs writes, no firmware, no root. Mutation variants must fail the
same behavioral oracle as the baseline. A crash/syntax error is not a
killed mutant: the targeted check must report a behavioral mismatch.
"""
import hashlib
import importlib.util
import os
from pathlib import Path
import random
import re
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "linux/m3-lab/rootfs-overlay-tab5/usr/lib/board/c6-stock-recovery.sh"
NETWORK = ROOT / "linux/m3-lab/rootfs-overlay/etc/init.d/S40network"
WATCH = ROOT / "linux/m3-lab/rootfs-overlay/usr/sbin/bootsyncd"
PREP = ROOT / "tools/prepare-tab5-c6-stock.py"


def load_python(source, name="prep"):
    # Same implementation text, loaded without executing CLI.
    namespace = {"__name__": name}
    exec(compile(source, str(PREP), "exec"), namespace)
    return namespace["validate_app"]


def image(payload, hashed=True, chip=13):
    header = bytearray(24)
    header[0], header[1], header[23] = 0xE9, 1, int(hashed)
    header[12:14] = chip.to_bytes(2, "little")
    segment = bytes.fromhex("3254cdab") + bytes(252) + payload
    raw = bytes(header) + struct.pack("<II", 0x40800000, len(segment)) + segment
    check = 0xEF
    for b in segment:
        check ^= b
    raw += bytes((-len(raw) - 1) % 16) + bytes([check])
    return raw + (hashlib.sha256(raw).digest() if hashed else b"")


def accepted(validate, data, digest=None, slot=None):
    try:
        validate(data, digest if digest is not None else hashlib.sha256(data).hexdigest(),
                 slot if slot is not None else len(data))
    except ValueError:
        return False
    return True


def validator_cases(validate):
    # Deterministic generative/property-based tests: varying segment size,
    # checksum/hash mode, corruption, truncation, chip and capacity.
    rng = random.Random(46)
    results = {}
    for i in range(128):
        payload = rng.randbytes(rng.randrange(0, 1025))
        data = image(payload, hashed=bool(i % 2))
        results[f"valid:{i}"] = accepted(validate, data)
        results[f"sha:{i}"] = not accepted(validate, data, "0" * 64)
        results[f"slot:{i}"] = not accepted(validate, data, slot=len(data)-1)
        results[f"chip:{i}"] = not accepted(validate, image(payload, chip=5))
        results[f"suffix:{i}"] = not accepted(validate, data + b"\x00")
        results[f"truncate:{i}"] = not accepted(validate, data[:-1])
        corrupt = bytearray(data)
        corrupt[36 + rng.randrange(252)] ^= 1
        results[f"corrupt:{i}"] = not accepted(validate, bytes(corrupt))
        corrupt = bytearray(data)
        corrupt[32] ^= 1
        # Repair checksum and appended hash so the descriptor gate is isolated.
        pos = len(corrupt) - (32 if i % 2 else 0)
        corrupt[pos-1] ^= 1
        if i % 2:
            corrupt[pos:] = hashlib.sha256(corrupt[:pos]).digest()
        results[f"descriptor:{i}"] = not accepted(validate, bytes(corrupt))
        if i % 2:
            corrupt = bytearray(data)
            corrupt[-1] ^= 1
            results[f"hash:{i}"] = not accepted(validate, bytes(corrupt))
    return results


def substitute(source, old, new):
    if source.count(old) != 1:
        raise AssertionError(f"mutation anchor changed: {old}")
    return source.replace(old, new, 1)


def function(source, name):
    match = re.search(rf"(?m)^{name}\(\) \{{\n.*?^\}}", source, re.S | re.M)
    if not match:
        raise AssertionError(f"missing production function {name}")
    return match.group(0) + "\n"


def shell(script, *args):
    return subprocess.run(["sh", "-c", script, "test", *map(str, args)],
                          text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=10, check=False)


def bundle_results(source):
    results = {}
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        helper = tmp / "helper.sh"
        helper.write_text(source)
        folder = tmp / "bundle"
        folder.mkdir()
        # Use real SHA-256, byte-count, and header inspection. On hosts
        # without the util-linux hexdump applet, emulate just its -n/-e
        # formatting with Python, not the production acceptance decision.
        script = r'''
. "$1"
if ! command -v hexdump >/dev/null 2>&1; then
    hexdump() {
        python3 -c 'import sys; print(open(sys.argv[-1],"rb").read(36).hex(),end="")' "$@"
    }
fi
c6_stock_bundle "$2"
'''
        data = image(b"abc")
        cases = [
            ("valid", data, None, None, None, "", True),
            ("hash", data, "0"*64, None, None, "", False),
            ("bytes", data, None, len(data)+1, len(data)+1, "", False),
            ("capacity", data, None, None, len(data)-1, "", False),
            ("chip", image(b"abc", chip=5), None, None, None, "", False),
            ("merged", b"\0"*64 + data, None, None, None, "", False),
            ("trailing_manifest", data, None, None, None, "extra=1\n", False),
            ("shell_input", data, None, None, "1;echo bad", "", False),
            ("missing", None, None, None, None, "", False),
        ]
        for name, blob, digest, size, slot, extra, expected in cases:
            f = folder / "network_adapter.bin"
            if blob is None:
                f.unlink(missing_ok=True)
                blob = data
            else:
                f.write_bytes(blob)
            (folder / "restore.conf").write_text(
                f"format=tab5-c6-stock-v1\nsha256={digest or hashlib.sha256(blob).hexdigest()}\n"
                f"bytes={size or len(blob)}\nslot_bytes={slot or len(blob)}\n{extra}"
            )
            run = shell(script, helper, folder)
            if run.returncode not in (0, 1):
                raise AssertionError(f"bundle test crashed: {run}")
            results[name] = (run.returncode == 0) == expected
            # A refusal says why (stderr), never a bare exit status.
            results[name] &= expected or "C6 recovery: " in run.stderr
        (folder / "network_adapter.bin").write_bytes(data)
        lines = [f"format=tab5-c6-stock-v1", f"sha256={hashlib.sha256(data).hexdigest()}",
                 f"bytes={len(data)}", f"slot_bytes={len(data)}"]
        variants = {
            # What text mode on Windows writes.
            "crlf": "\r\n".join(lines) + "\r\n",
            "format": "\n".join(["format=other"] + lines[1:]) + "\n",
            "sha_key": "\n".join([lines[0], lines[1].replace("sha256=", "SHA256=")] + lines[2:]) + "\n",
            "upper_digest": "\n".join([lines[0], "sha256=" + lines[1][7:].upper()] + lines[2:]) + "\n",
        }
        for name, manifest in variants.items():
            (folder / "restore.conf").write_bytes(manifest.encode())
            run = shell(script, helper, folder)
            if run.returncode not in (0, 1):
                raise AssertionError(f"bundle test crashed: {run}")
            results[name] = run.returncode == 1 and "C6 recovery: " in run.stderr
    return results


def stage_results(source):
    """c6_stock_stage: every failure and an interrupt give the locks back."""
    results = {}
    script = r'''
. "$1"
NET_LOCK=$2/net
C6_STOCK_DIR=$2/stock
C6_STOCK_IMAGE=$2/app.bin
mode=$3
net_acquire() { mkdir "$NET_LOCK"; }
c6_stock_hash_file() { [ "$mode" != badhash ]; }
cp() {
    case "$mode" in
        interrupt) kill -INT $$ ;;
        hangup) kill -HUP $$ ;;
        nocopy) return 1 ;;
    esac
    command cp "$@"
}
c6_stock_stage
rc=$?
# Reached only without a pending signal: the caller goes on to teardown.
echo "staged rc=$rc"
exit $rc
'''
    cases = [
        # mode, exit status, locks left behind, "staged" line printed
        ("ok", 0, True, True),
        ("interrupt", 130, False, False),
        ("hangup", 130, False, False),
        ("nocopy", 1, False, True),
        ("badhash", 1, False, True),
        ("busy", 1, None, True),
    ]
    for mode, rc, kept, printed in cases:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            helper = tmp / "helper.sh"
            helper.write_text(source)
            (tmp / "app.bin").write_bytes(b"app")
            if mode == "busy":
                (tmp / "net").mkdir()
            run = shell(script, helper, tmp, mode)
            net, stock = (tmp / "net").exists(), (tmp / "stock").exists()
            ok = run.returncode == rc and ("staged" in run.stdout) == printed
            if kept is None:
                # Somebody else's lock: left alone, nothing staged.
                ok &= net and not stock
            else:
                ok &= net == kept and stock == kept
                ok &= not kept or (tmp / "stock/image.bin").read_bytes() == b"app"
            results[mode] = ok
    return results


def poll_results(source):
    results = {}
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        helper = tmp / "helper.sh"
        helper.write_text(source)
        script = r'''
. "$1"
C6_STOCK_DIR=$2
C6_STOCK_BYTES=100
trace=$3
cancel_ok=$4
step=0
c6_stock_status() {
    step=$((step + 1))
    IFS=: read -r C6_STOCK_RESULT _c6_fake < "$trace.$step"
}
c6_stock_read_bytes() { _c6_done=$_c6_fake; }
c6_stock_cancel() {
    printf 'cancel\n' >> "$C6_STOCK_DIR/actions"
    [ "$cancel_ok" = yes ]
}
net_tick() { :; }
c6_stock_poll 2 4
'''
        cases = [
            ("ack", ["1:0", "2:25", "2:100", "3:100"], "yes", 0, 0),
            ("wrong_bytes", ["3:99"], "yes", 1, 0),
            ("missing_bytes", ["3:unknown"], "yes", 1, 0),
            ("driver_error", ["2:20", "-5:20"], "yes", 1, 0),
            ("lost_status", ["2:20"], "yes", 1, 0),
            ("unknown_state", ["8:20"], "yes", 1, 0),
            ("cancel_armed", ["1:0"]*5, "yes", 1, 1),
            ("cancel_race", ["1:0", "1:0", "1:0", "2:50", "3:100"], "no", 0, 1),
            ("timeout_writing", ["2:80"]*5, "yes", 1, 0),
        ]
        for name, trace, cancel, rc, ncancels in cases:
            action = tmp / "actions"
            action.unlink(missing_ok=True)
            log = tmp / "progress.log"
            log.unlink(missing_ok=True)
            prefix = tmp / name
            for i, record in enumerate(trace, 1):
                Path(f"{prefix}.{i}").write_text(record + "\n")
            run = shell(script, helper, tmp, prefix, cancel)
            count = action.read_text().count("cancel\n") if action.exists() else 0
            if run.returncode not in (0, 1):
                raise AssertionError(f"poll test crashed: {run}")
            results[name] = run.returncode == rc and count == ncancels
            if rc == 0:
                results[name] &= "stock boot NOT yet verified" in run.stdout
    return results


def network_results(source):
    code = function(source, "net_claim") + function(source, "net_acquire")
    results = {}
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        helper = tmp / "lock.sh"
        helper.write_text(code)
        lock = tmp / "net"
        stock = tmp / "stock"
        script = r'''
. "$1"
NET_LOCK=$2
C6_STOCK_LOCK=$3
net_acquire
'''
        def run():
            answer = shell(script, helper, lock, stock)
            if answer.returncode not in (0, 1):
                raise AssertionError(f"lock test crashed: {answer}")
            return answer.returncode

        results["empty"] = run() == 0 and lock.is_dir()
        shutil.rmtree(lock)
        lock.mkdir()
        (lock / "pid").write_text(str(os.getpid()) + "\n")
        results["live_owner"] = run() == 1
        shutil.rmtree(lock)
        lock.mkdir()
        (lock / "pid").write_text("2147483647\n")
        stock.mkdir()
        results["reserved_stale"] = run() == 1 and (lock / "pid").read_text().strip() == "2147483647"
        stock.rmdir()
        results["stale_owner"] = run() == 0
        shutil.rmtree(lock)
        Path(str(lock)+".guard").mkdir()
        results["acquisition_in_progress"] = run() == 1 and not lock.exists()
        guard = Path(str(lock)+".guard")
        if guard.exists():
            guard.rmdir()
        if lock.exists():
            shutil.rmtree(lock)
        # Concurrent claimers both target the same stale owner; exactly
        # one keeps the lock while alive. Parent releases after both exit.
        lock.mkdir()
        (lock / "pid").write_text("2147483647\n")
        held = r'''
. "$1"
NET_LOCK=$2
C6_STOCK_LOCK=$3
if net_acquire; then
    printf '%s\n' "$$" >> "$4"
    sleep 1
    exit 0
fi
exit 1
'''
        winners = tmp / "winners"
        procs = [subprocess.Popen(["sh","-c",held,"test",str(helper),str(lock),str(stock),str(winners)])
                 for _ in range(8)]
        codes = [p.wait(timeout=5) for p in procs]
        results["concurrent_reclaim"] = codes.count(0) == 1 and winners.exists() and winners.read_text().count("\n") == 1
        shutil.rmtree(lock, ignore_errors=True)
        # A guard that another acquirer holds for a moment is waited out,
        # not reported as "busy": mkdir of the guard fails three times.
        brief = r'''
. "$1"
NET_LOCK=$2
C6_STOCK_LOCK=$3
n=0
mkdir() {
    case "$1" in *.guard) n=$((n + 1)); [ "$n" -gt 3 ] || return 1 ;; esac
    command mkdir "$@"
}
net_acquire
'''
        answer = shell(brief, helper, lock, stock)
        results["guard_released_soon"] = (answer.returncode == 0 and lock.is_dir()
                                          and not Path(str(lock)+".guard").exists())
    return results


def handoff_results(source):
    """start/stop give the lock to the requests queued while they held it."""
    code = "".join(function(source, n) for n in ("net_queued", "net_owns", "net_unlock", "net_drain", "net_release"))
    script = r'''
. "$1"
NET_LOCK=$2/net
NET_PENDING=$2/pending
net_dispatch() { printf '%s\n' "$*" >> "$NET_LOCK/../dispatched"; }
net_done() { : > "$NET_LOCK.done"; }
net_acquire() { mkdir "$NET_LOCK" 2>/dev/null; }
mkdir "$NET_LOCK"
echo $$ > "$NET_LOCK/pid"
trap 'rm -rf "$NET_LOCK"; : > "$NET_LOCK.trap"' EXIT
net_release
'''
    results = {}
    for name, pending in (("queued", "hostname\nssid psk\n"), ("idle", None)):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            helper = tmp / "net.sh"
            helper.write_text(code)
            if pending:
                (tmp / "pending").write_text(pending)
            run = shell(script, helper, tmp)
            if run.returncode:
                raise AssertionError(f"handoff test crashed: {run}")
            sent = (tmp / "dispatched").read_text() if (tmp / "dispatched").exists() else ""
            ok = not (tmp / "net").exists() and not (tmp / "net.trap").exists()
            if pending:
                ok &= sent == "hostname ssid psk\n" and not (tmp / "pending").exists()
                ok &= (tmp / "net.done").exists()
            else:
                # Nothing was applied: no finished-apply count for m5-config.
                ok &= sent == "" and not (tmp / "net.done").exists()
            results[name] = ok
    return results


def reboot_results(source):
    """bootsyncd never reboots the P4 while the recovery reservation exists."""
    code = function(source, "import_reboot")
    script = r'''
. "$1"
C6_STOCK_LOCK=$2/stock
BOOT_IMG=$2/boot.img
SEEN_REF=$2/seen
DONE_FILE=$2/done
target=0:0
read_generation() { CURRENT=0:0; }
: > "$BOOT_IMG"
log() { printf '%s\n' "$*" >> "$C6_STOCK_LOCK.log"; }
tick() { :; }
pending_save_off() { : > "$C6_STOCK_LOCK.markoff"; }
reboot() { : > "$C6_STOCK_LOCK.rebooted"; exit 42; }
import_reboot "factory reset"
exit $?
'''
    results = {}
    for name, reserved in (("reserved", True), ("free", False)):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            fn = tmp / "func.sh"
            fn.write_text(code)
            if reserved:
                (tmp / "stock").mkdir()
            run = shell(script, fn, tmp)
            rebooted = (tmp / "stock.rebooted").exists()
            if reserved:
                results[name] = (run.returncode == 1 and not rebooted
                                 and not (tmp / "stock.markoff").exists()
                                 and "NOT rebooting (factory reset)" in (tmp / "stock.log").read_text())
            else:
                results[name] = run.returncode == 42 and rebooted and (tmp / "stock.markoff").exists()
    return results


def watch_results(source):
    code = function(source, "c6_watch") + function(source, "ap_watch")
    script = r'''
. "$1"
C6_OBS=$2/obs
C6_NET_LOCK=$2/net
C6_STOCK_LOCK=$2/stock
C6_STATUS=$2/status
C6_NET_CTL=$2/ctl
C6_WATCH_TICKS=1
C6_TICKS=0; C6_HOLD=0; C6_MISS=0; C6_TRIES=0; AP_MISS=0; AP_TRIES=0
log() { :; }
for i in 1 2 3 4; do c6_watch; done
wait
'''
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        fn = tmp / "func.sh"
        fn.write_text(code)
        ctl = tmp / "ctl"
        ctl.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + str(tmp/"calls") + "\"\n")
        ctl.chmod(0o755)
        (tmp/"stock").mkdir()
        (tmp/"obs").write_text("status=read_fail\n")
        (tmp/"status").write_text("status=AP_FAILED\n")
        result = shell(script, fn, tmp)
        if result.returncode:
            raise AssertionError(result)
        return {"no_watch_reset_during_reservation": not (tmp/"calls").exists()}


def mutation_suite(source, oracle, mutations):
    baseline = oracle(source)
    failing = [k for k, v in baseline.items() if not v]
    if failing:
        raise AssertionError(f"baseline failed: {failing}")
    print(f"BASELINE PASS {oracle.__name__}: {len(baseline)} checks")
    for name, old, new in mutations:
        changed = substitute(source, old, new)
        result = oracle(changed)
        killed_by = [k for k, v in result.items() if not v]
        if not killed_by:
            raise AssertionError(f"surviving implementation mutation: {name}")
        print(f"KILLED {name}: {', '.join(killed_by[:4])}")
    return len(mutations)


def main():
    count = 0
    count += mutation_suite(PREP.read_text(), lambda s: validator_cases(load_python(s)), [
        ("ignore_trusted_digest", "if len(digest) != 64 or hashlib.sha256(data).hexdigest() != digest.lower():", "if False:"),
        ("ignore_slot_capacity", "if not 288 <= len(data) <= slot_bytes <= MAX_APP:", "if not 288 <= len(data) <= MAX_APP:"),
        ("ignore_chip_id", ' or int.from_bytes(data[12:14], "little") != 13', ""),
        ("ignore_app_descriptor", 'if data[32:36] != bytes.fromhex("3254cdab"):', "if False:"),
        ("ignore_image_checksum", "if end > len(data) or data[end - 1] != checksum:", "if end > len(data):"),
        ("ignore_appended_hash", " or hashlib.sha256(data[:end]).digest() != data[end:]", ""),
        ("allow_trailing_bytes", "elif len(data) != end:", "elif len(data) < end:"),
    ])
    count += mutation_suite(HELPER.read_text(), bundle_results, [
        ("shell_ignore_digest", '[ "$\u007b_c6_h%% *}" = "$C6_STOCK_SHA" ] || return 1', ":"),
        ("shell_ignore_size", '[ "$_c6_n" -eq "$C6_STOCK_BYTES" ] 2>/dev/null || return 1', ":"),
        ("shell_ignore_slot", '[ "$C6_STOCK_BYTES" -le "$C6_STOCK_SLOT" ]', ":"),
        ("shell_accept_bad_header", '*) return 1 ;;\n\tesac\n}\n\nc6_stock_bundle()', '*) return 0 ;;\n\tesac\n}\n\nc6_stock_bundle()'),
    ])
    count += mutation_suite(HELPER.read_text(), poll_results, [
        ("ack_wrong_byte_count", '[ "$_c6_done" = "$C6_STOCK_BYTES" ] ||', 'true ||'),
        ("driver_error_is_success", '-*) c6_stock_fail "OTA failed ($C6_STOCK_RESULT); inspect dmesg"; return 1 ;;', '-*) return 0 ;;'),
        ("timeout_is_success", '{ c6_stock_fail "OTA still unconfirmed; do NOT reset while state=2"; return 1; }', '{ return 0; }'),
        ("cancel_while_writing", '2) ;;', '2) c6_stock_cancel || true ;;'),
        ("ack_is_stock_boot", "OTA END acknowledged; stock boot NOT yet verified.", "Stock boot verified."),
    ])
    count += mutation_suite(NETWORK.read_text(), network_results, [
        ("steal_stock_reservation", 'if [ ! -d "$C6_STOCK_LOCK" ]; then', 'if true; then'),
        ("ignore_acquisition_guard", '[ "$_net_try" -lt 20 ] || return 1', '[ "$_net_try" -lt 20 ] || break'),
        ("guard_never_retried", '[ "$_net_try" -lt 20 ] || return 1', 'return 1'),
    ])
    count += mutation_suite(NETWORK.read_text(), handoff_results, [
        ("strand_queued_requests", 'if [ -s "$NET_PENDING" ]; then', 'if false; then'),
        ("exit_trap_steals_next_lock", '\ttrap - EXIT\n', '\t:\n'),
    ])
    count += mutation_suite(HELPER.read_text(), stage_results, [
        ("interrupt_keeps_reservation", """trap 'rm -rf "$C6_STOCK_DIR" "$NET_LOCK"; exit 130' HUP INT TERM""", ":"),
        ("stage_failure_keeps_lock", '\t\trm -rf "$C6_STOCK_DIR" "$NET_LOCK"\n', '\t\t:\n'),
    ])
    count += mutation_suite(WATCH.read_text(), reboot_results, [
        ("reboot_during_recovery", 'if [ -d "$C6_STOCK_LOCK" ]; then', 'if false; then'),
    ])
    count += mutation_suite(WATCH.read_text(), watch_results, [
        ("watch_ignores_stock_reservation", '[ -d "$C6_STOCK_LOCK" ] && return 0', ':'),
    ])
    print(f"IMPLEMENTATION MUTATION: {count}/{count} targeted mutants killed")


if __name__ == "__main__":
    main()
