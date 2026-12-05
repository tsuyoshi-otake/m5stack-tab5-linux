"""capture-serial.py PORT SESSION.json OUT.json

Types a scripted session on a board's serial console, one key at a time, and
records what the board sends back after each key: the real bytes of the
shell, vi and MicroPython.  The demo replays those bytes on the 3D panel.

SESSION.json: {"setup": [shell lines run before recording],
               "cleanup": [shell lines run afterwards],
               "steps": [{"type": "text", "text": "uname -a"},
                         {"type": "key", "key": "enter", "until": "prompt"},
                         {"type": "key", "key": "esc"}, ...]}
OUT.json:     {"steps": [{"key": "u", "out": "<hex>", "first_ms": 3, "last_ms": 4}, ...]}

The terminal is set to 80 x 22, the Tab5 panel console's size, so full-screen
programs lay themselves out as they do on the panel.  DTR/RTS stay low (they
are the board's reset lines).
"""
import json
import sys
import time

import serial

PROMPT = b" # "
KEYS = {"enter": b"\r", "esc": b"\x1b", "tab": b"\t", "backspace": b"\x7f",
        "up": b"\x1b[A", "down": b"\x1b[B", "right": b"\x1b[C", "left": b"\x1b[D",
        "ctrl-c": b"\x03", "ctrl-d": b"\x04", "ctrl-l": b"\x0c"}


def open_port(port):
    s = serial.Serial()
    s.port = port
    s.baudrate = 115200
    s.timeout = 0.02
    s.dtr = False
    s.rts = False
    s.open()
    s.dtr = False
    s.rts = False
    time.sleep(0.3)
    return s


def drain(s, quiet=0.25, limit=8.0, until=None):
    """Read until the line has been quiet for `quiet` s (and `until` was seen)."""
    out = b""
    t0 = time.monotonic()
    first = last = None
    while True:
        chunk = s.read(s.in_waiting or 1)
        now = time.monotonic()
        if chunk:
            if first is None:
                first = now - t0
            last = now - t0
            out += chunk
        idle = now - t0 - (last if last is not None else 0)
        done = until is None or until in out[-64:]
        if done and idle >= quiet and (last is not None or now - t0 >= quiet):
            break
        if now - t0 > limit:
            break
    return out, first, last


def shell(s, line, wait=6.0):
    s.write(line.encode() + b"\r")
    out, _, _ = drain(s, 0.3, wait, PROMPT)
    return out.decode(errors="replace")


def main():
    port, session_file, out_file = sys.argv[1:4]
    with open(session_file, encoding="utf-8") as f:
        session = json.load(f)
    s = open_port(port)
    s.write(b"\x03")
    time.sleep(0.4)
    s.write(b"\r")
    drain(s, 0.5, 3.0)
    size = shell(s, "stty size").replace("\r", "").split("\n")
    size = [l for l in size if l.strip() and l.strip()[0].isdigit()]
    old_rows, old_cols = (size[0].split() + ["24", "80"])[:2] if size else ("24", "80")
    if old_rows == "0" or old_cols == "0":
        old_rows, old_cols = "24", "80"
    shell(s, "stty rows 22 cols 80")
    for line in session.get("setup", []):
        print("setup:", line, "->", shell(s, line).strip()[-200:])
    # A fresh prompt on a clean line is where the recording starts.
    s.write(b"\r")
    drain(s, 0.4, 3.0, PROMPT)

    steps = []

    def send(label, data, quiet, until, limit):
        s.write(data)
        out, first, last = drain(s, quiet, limit, until)
        steps.append({"key": label, "sent": data.hex(), "out": out.hex(),
                      "first_ms": None if first is None else round(first * 1000, 1),
                      "last_ms": None if last is None else round(last * 1000, 1)})

    for st in session["steps"]:
        quiet = st.get("quiet", 0.12)
        until = PROMPT if st.get("until") == "prompt" else None
        limit = st.get("limit", 20.0 if until else 3.0)
        if st["type"] == "text":
            for ch in st["text"]:
                send(ch, ch.encode(), quiet, None, limit)
        elif st["type"] == "key":
            send(st["key"], KEYS[st["key"]], st.get("quiet", 0.3), until, limit)
        elif st["type"] == "mark":
            steps.append({"mark": st["name"]})
        else:
            raise SystemExit("unknown step type %r" % st["type"])

    for line in session.get("cleanup", []):
        print("cleanup:", line, "->", shell(s, line).strip()[-120:])
    shell(s, "stty rows %s cols %s" % (old_rows, old_cols))
    s.close()
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump({"port_note": "recorded over the USB serial console at 80x22",
                   "steps": steps}, f, indent=0)
    n = sum(1 for x in steps if "key" in x)
    print("recorded %d keys -> %s" % (n, out_file))


main()
