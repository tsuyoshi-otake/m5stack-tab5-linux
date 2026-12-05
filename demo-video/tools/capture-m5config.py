"""capture-m5config.py WORKDIR EVENTS.json OUT.json

Drives m5-config's panel menu (started by m5cfg-env.sh) with the events of
EVENTS.json and records the bytes the menu draws after each one, with their
timing, so pauses the menu makes on purpose (the tapped-button flash, the wait
for the flash save) can be told apart later.

EVENTS.json: [{"ev": "T 4 10", "note": "tap Wi-Fi"}, {"ev": "K h"}, ...,
              {"file": "run/status.txt", "text": "ip_address=...\n"}]
  "file" entries write a stub file before the next event (the live IP address
  that update-status would publish on the board).
OUT.json: {"steps": [{"ev": "start"|event, "note": ..., "chunks": [[ms, hex], ...]}]}
"""
import json
import os
import subprocess
import sys
import threading
import time


def main():
    work, events_file, out_file = sys.argv[1:4]
    here = os.path.dirname(os.path.abspath(__file__))
    with open(events_file, encoding="utf-8") as f:
        events = json.load(f)
    work_posix = work.replace("\\", "/")
    if len(work_posix) > 1 and work_posix[1] == ":":   # C:/x -> /c/x: a colon would split PATH
        work_posix = "/" + work_posix[0].lower() + work_posix[2:]
    proc = subprocess.Popen(["sh", os.path.join(here, "m5cfg-env.sh").replace("\\", "/"), work_posix],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
    chunks = []
    lock = threading.Lock()

    def reader():
        while True:
            data = os.read(proc.stdout.fileno(), 65536)
            if not data:
                break
            with lock:
                chunks.append((time.monotonic(), data))

    threading.Thread(target=reader, daemon=True).start()
    wait_file = os.path.join(work, "key.wait")
    ev_file = os.path.join(work, "key.ev")

    def settle(limit=60.0):
        """Until the menu waits for an event and has been quiet for 0.3 s."""
        t0 = time.monotonic()
        while time.monotonic() - t0 < limit:
            if proc.poll() is not None:
                time.sleep(0.4)
                return False
            with lock:
                last = chunks[-1][0] if chunks else t0
            if os.path.exists(wait_file) and time.monotonic() - last > 0.3:
                return True
            time.sleep(0.02)
        raise SystemExit("menu did not come back for an event within %.0f s" % limit)

    def take(t_ref):
        with lock:
            got = [[round((t - t_ref) * 1000, 1), d.hex()] for t, d in chunks]
            chunks.clear()
        return got

    steps = []
    t_ref = time.monotonic()
    alive = settle()
    steps.append({"ev": "start", "chunks": take(t_ref)})
    for e in events:
        if "file" in e:
            with open(os.path.join(work, e["file"]), "w", newline="\n") as f:
                f.write(e["text"])
            continue
        if not alive:
            print("menu ended before event", e)
            break
        t_ref = time.monotonic()
        with open(ev_file + ".tmp", "w", newline="\n") as f:
            f.write(e["ev"] + "\n")
        os.replace(ev_file + ".tmp", ev_file)
        # the stand-in removes key.wait when it takes the event
        t0 = time.monotonic()
        while os.path.exists(wait_file) and time.monotonic() - t0 < 10:
            time.sleep(0.01)
        alive = settle()
        steps.append({"ev": e["ev"], "note": e.get("note", ""), "chunks": take(t_ref)})
    if alive:
        with open(ev_file, "w", newline="\n") as f:
            f.write("QUIT\n")
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
    tail = take(t_ref)
    if tail:
        steps.append({"ev": "end", "chunks": tail})
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump({"steps": steps}, f, indent=0)
    print("recorded %d steps -> %s (menu rc %s)" % (len(steps), out_file, proc.returncode))


main()
