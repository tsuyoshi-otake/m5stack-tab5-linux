#!/usr/bin/env python3
"""Prepare an offline, operator-attested Tab5 C6 stock OTA app bundle.

No hardware access, downloads or flash writes. The app SHA-256 and the
minimum OTA slot capacity must come from trusted, separately verified
sources; this tool cannot identify the installed stock partition table.
"""
import argparse
import hashlib
from pathlib import Path
import struct

MAX_APP = 4 * 1024 * 1024


def validate_app(data: bytes, digest: str, slot_bytes: int) -> None:
    if not 288 <= len(data) <= slot_bytes <= MAX_APP:
        raise ValueError("image does not fit the attested OTA slot")
    if len(digest) != 64 or hashlib.sha256(data).hexdigest() != digest.lower():
        raise ValueError("SHA-256 does not match the trusted app digest")
    if data[0] != 0xE9 or int.from_bytes(data[12:14], "little") != 13:
        raise ValueError("not an ESP32-C6 image")
    count = data[1]
    if not 1 <= count <= 16 or data[23] not in (0, 1):
        raise ValueError("invalid ESP image header")
    if data[32:36] != bytes.fromhex("3254cdab"):
        raise ValueError("not an ESP-IDF app (do not supply merged flash or bootloader)")
    pos = 24
    checksum = 0xEF
    for segment in range(count):
        if pos + 8 > len(data):
            raise ValueError("truncated segment header")
        _, size = struct.unpack_from("<II", data, pos)
        pos += 8
        if size > len(data) - pos or (segment == 0 and size < 256):
            raise ValueError("truncated segment or app descriptor")
        for byte in data[pos:pos + size]:
            checksum ^= byte
        pos += size
    end = (pos + 16) & ~15
    if end > len(data) or data[end - 1] != checksum:
        raise ValueError("ESP image checksum mismatch")
    if data[23]:
        if len(data) != end + 32 or hashlib.sha256(data[:end]).digest() != data[end:]:
            raise ValueError("appended image hash mismatch or trailing data")
    elif len(data) != end:
        raise ValueError("unexpected trailing data (only a standalone app is supported)")


def prepare(app: Path, output: Path, digest: str, slot_bytes: int) -> None:
    if app.stat().st_size > MAX_APP:
        raise ValueError("image exceeds maximum supported size")
    data = app.read_bytes()
    validate_app(data, digest, slot_bytes)
    output.mkdir()
    (output / "network_adapter.bin").write_bytes(data)
    # Bytes, not text: the board compares each line exactly, and text mode
    # on Windows would write CRLF.
    (output / "restore.conf").write_bytes(
        f"format=tab5-c6-stock-v1\nsha256={digest.lower()}\n"
        f"bytes={len(data)}\nslot_bytes={slot_bytes}\n".encode("ascii")
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="official standalone ESP32-C6 SDIO app")
    parser.add_argument("output", type=Path, help="new bundle directory")
    parser.add_argument("--sha256", required=True, help="trusted app digest")
    parser.add_argument("--slot-bytes", required=True, type=lambda x: int(x, 0),
                        help="smaller actual C6 OTA slot, checked against original layout")
    args = parser.parse_args()
    try:
        prepare(args.app, args.output, args.sha256, args.slot_bytes)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print("Prepared candidate; compatibility and stock boot are not verified.")


if __name__ == "__main__":
    main()
