#!/usr/bin/env python3
"""Exercise the NOMMU offset helper from the Tab5-only patch without a board."""
from pathlib import Path
import shutil
import subprocess
import tempfile

patch = Path(__file__).resolve().parents[1] / "tab5/0142-tab5-fb-page-offset.patch"
body = patch.read_text(encoding="utf8")
assert 'of_property_read_bool(info->device->of_node, "espressif,flush-cache")' in body
assert "return esp32p4_fb_area(info, pgoff, len);" in body
assert "esp32p4_fb_area(info, vma->vm_pgoff, len);" in body
assert "IS_ERR_VALUE(addr) || vma->vm_start != addr" in body
header = body.split("+++ b/drivers/video/fbdev/esp32p4-fb-area.h\n", 1)[1].split("--- a/", 1)[0]
code = "\n".join(line[1:] for line in header.splitlines() if line.startswith("+"))

source = """
#include <assert.h>
#include <limits.h>
#include <errno.h>
#define PAGE_SHIFT 12
struct fb_info {
    unsigned long screen_base;
    struct { unsigned long smem_len; } fix;
};
""" + code + """
int main(void)
{
    const unsigned long base = 0x49000ec0, size = 720 * 1280 * 2, page = 4096;
    const unsigned long invalid = (unsigned long)-EINVAL;
    struct fb_info fb = { base, { size } };
    assert(esp32p4_fb_area(&fb, 0, size) == base);
    for (unsigned long i = 0; i < size / page; i++)
        assert(esp32p4_fb_area(&fb, i, page) == base + page * i);
    assert(esp32p4_fb_area(&fb, 0, 0) == invalid);
    assert(esp32p4_fb_area(&fb, size / page, page) == invalid);
    assert(esp32p4_fb_area(&fb, size / page - 1, 2 * page) == invalid);
    assert(esp32p4_fb_area(&fb, 1, ULONG_MAX) == invalid);
    assert(esp32p4_fb_area(&fb, 1UL << 20, page) == invalid);
    assert(esp32p4_fb_area(&fb, ULONG_MAX, page) == invalid);
    fb.screen_base = ULONG_MAX - page;
    assert(esp32p4_fb_area(&fb, 1, page) == invalid);
    return 0;
}
"""
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)
    (path / "offset.c").write_text(source, encoding="utf8")
    if shutil.which("cl") and not shutil.which("cc"):
        build = ["cl", "/nologo", "/std:c11", "offset.c"]
        binary = path / "offset.exe"
    else:
        build = ["cc", "-std=c11", "-Wall", "-Werror", "offset.c", "-o", "offset"]
        binary = path / "offset"
    subprocess.run(build, cwd=tmp, check=True)
    subprocess.run([str(binary)], cwd=tmp, check=True)
print("PASS: Tab5 NOMMU framebuffer pages, bounds and overflow")
