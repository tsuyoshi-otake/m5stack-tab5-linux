#!/usr/bin/env python3
"""Host-only recovery bundle tests. Synthetic ESP image; never flash it."""
import hashlib
import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "prepare_c6", ROOT / "tools/prepare-tab5-c6-stock.py"
)
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)


def image():
    header = bytearray(24)
    header[0], header[1], header[12], header[23] = 0xE9, 1, 13, 1
    payload = bytes.fromhex("3254cdab") + bytes(252)
    raw = bytes(header) + struct.pack("<II", 0x40800000, len(payload)) + payload
    check = 0xEF
    for b in payload:
        check ^= b
    raw += bytes((-len(raw) - 1) % 16) + bytes([check])
    return raw + hashlib.sha256(raw).digest()


class BundleTests(unittest.TestCase):
    def test_valid_and_manifest(self):
        data = image()
        digest = hashlib.sha256(data).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / "app.bin"
            app.write_bytes(data)
            out = Path(tmp) / "bundle"
            MOD.prepare(app, out, digest, 0x120000)
            self.assertEqual((out / "network_adapter.bin").read_bytes(), data)
            self.assertEqual(
                (out / "restore.conf").read_bytes(),
                f"format=tab5-c6-stock-v1\nsha256={digest}\n"
                f"bytes={len(data)}\nslot_bytes={0x120000}\n".encode("ascii"))
            with self.assertRaises(FileExistsError):
                MOD.prepare(app, out, digest, 0x120000)

    def test_invalid(self):
        data = image()
        variants = [
            data[:-1], data + b"\0", b"\xff" + data[1:],
            data[:12] + b"\x05" + data[13:],
            data[:32] + b"\0" + data[33:],
            data[:40] + b"\x01" + data[41:],
            data[:28] + b"\xff\xff\xff\x7f" + data[32:],
        ]
        for variant in variants:
            with self.subTest(length=len(variant), prefix=variant[:40]):
                with self.assertRaises(ValueError):
                    MOD.validate_app(variant, hashlib.sha256(variant).hexdigest(), 0x120000)
        with self.assertRaises(ValueError):
            MOD.validate_app(data, "0" * 64, 0x120000)
        with self.assertRaises(ValueError):
            MOD.validate_app(data, hashlib.sha256(data).hexdigest(), len(data)-1)


if __name__ == "__main__":
    unittest.main()
