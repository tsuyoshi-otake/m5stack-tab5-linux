#!/usr/bin/env python3
"""Compile and exercise the actual added driver admission code on a host.

Kernel primitives are stubbed; this checks transition logic, not locking
implementation, kernel ABI, SDIO timing or on-target compilation.
"""
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PATCH = ROOT / "linux/buildroot-external/package/esp-hosted-ng/0050-stock-c6-ota-result.patch"
STUB = r"""
#include <errno.h>
#include <stdbool.h>
#include <stddef.h>
#include <string.h>
#include <stdio.h>
#include <pthread.h>
#define DEFINE_MUTEX(n) pthread_mutex_t n = PTHREAD_MUTEX_INITIALIZER
#define mutex_lock(n) pthread_mutex_lock(n)
#define mutex_unlock(n) pthread_mutex_unlock(n)
#define WRITE_ONCE(v, x) ((v) = (x))
#define module_param_named(a, b, c, d)
#define module_param_cb(a, b, c, d)
struct kernel_param { int unused; };
struct kernel_param_ops {
    int (*set)(const char *, const struct kernel_param *);
};
static char *ota_file;
static void strscpy(char *dst, const char *src, size_t size)
{
    snprintf(dst, size, "%s", src);
}
"""
HARNESS = r"""
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %s\n", #x); return 1; } } while (0)
static void clean(void)
{
    stock_ota_result = 0;
    stock_ota_bytes = 99;
    stock_ota_path[0] = '\0';
    ota_file = NULL;
}
static void *race_arm(void *p)
{
    int *ret = p;
    *ret = stock_ota_ops.set("/valid.bin", NULL);
    return NULL;
}
int main(void)
{
    char out[256] = {0};
    char large[257];
    pthread_t threads[8];
    int rc[8], winners = 0;
    clean();
    CHECK(!stock_ota_take(out));
    CHECK(stock_ota_set("", NULL) == -EINVAL);
    CHECK(stock_ota_set("relative.bin", NULL) == -EINVAL);
    CHECK(stock_ota_set("/bad\nextra", NULL) == -EINVAL);
    memset(large, 'a', sizeof(large));
    large[0] = '/'; large[256] = '\0';
    CHECK(stock_ota_set(large, NULL) == -EINVAL);
    CHECK(stock_ota_set("cancel", NULL) == -EBUSY);
    ota_file = "/legacy.bin";
    CHECK(stock_ota_set("/valid.bin", NULL) == -EBUSY);
    ota_file = NULL;
    CHECK(stock_ota_set("/valid.bin\n", NULL) == 0);
    CHECK(stock_ota_bytes == 0 && stock_ota_result == 1);
    CHECK(stock_ota_set("/other.bin", NULL) == -EBUSY);
    CHECK(stock_ota_take(out));
    CHECK(!strcmp(out, "/valid.bin") && stock_ota_result == 2);
    CHECK(!stock_ota_take(out));
    CHECK(stock_ota_set("cancel", NULL) == -EBUSY);
    CHECK(stock_ota_set("/again.bin", NULL) == -EBUSY);
    stock_ota_result = 3;
    CHECK(stock_ota_set("/again.bin", NULL) == -EBUSY);
    CHECK(!stock_ota_take(out));
    clean();
    CHECK(stock_ota_set("/valid.bin", NULL) == 0);
    CHECK(stock_ota_set("cancel\n", NULL) == 0);
    CHECK(stock_ota_result == -ECANCELED && !stock_ota_take(out));
    CHECK(stock_ota_set("/again.bin", NULL) == -EBUSY);
    clean();
    for (int i = 0; i < 8; i++)
        CHECK(!pthread_create(&threads[i], NULL, race_arm, &rc[i]));
    for (int i = 0; i < 8; i++) {
        CHECK(!pthread_join(threads[i], NULL));
        CHECK(rc[i] == 0 || rc[i] == -EBUSY);
        if (!rc[i]) winners++;
    }
    CHECK(winners == 1 && stock_ota_result == 1);
    return 0;
}
"""
MUTANTS = [
    ("allow_repeat_arm", "stock_ota_result || (ota_file && *ota_file)", "(ota_file && *ota_file)"),
    ("ignore_legacy_ota", "stock_ota_result || (ota_file && *ota_file)", "stock_ota_result"),
    ("allow_cancel_after_take", "if (stock_ota_result != 1)", "if (stock_ota_result != 1 && stock_ota_result != 2)"),
    ("allow_second_take", "if (stock_ota_result == 1)", "if (stock_ota_result == 1 || stock_ota_result == 2)"),
    ("accept_relative_path", "else if (val[0] != '/')", "else if (false)"),
    ("do_not_consume_request", "WRITE_ONCE(stock_ota_result, 2);", "WRITE_ONCE(stock_ota_result, 1);"),
    ("cancel_is_rearmable", "WRITE_ONCE(stock_ota_result, -ECANCELED);", "WRITE_ONCE(stock_ota_result, 0);"),
]


def production():
    added = "\n".join(line[1:] for line in PATCH.read_text().splitlines()
                      if line.startswith("+") and not line.startswith("+++"))
    start = added.index("static DEFINE_MUTEX(stock_ota_lock);")
    end = added.index("\n}", added.index("static bool stock_ota_take(")) + 2
    return added[start:end]


def run_variant(source, work):
    c = work / "admission.c"
    exe = work / "admission"
    c.write_text(STUB + "\n" + source + "\n" + HARNESS)
    # A compile error cannot count as a killed mutation.
    subprocess.run(["cc", "-std=c11", "-pthread", "-Wall", "-Wextra",
                    "-Werror", str(c), "-o", str(exe)], check=True)
    return subprocess.run([str(exe)], text=True, capture_output=True,
                          timeout=10, check=False)


def main():
    source = production()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        baseline = run_variant(source, work)
        if baseline.returncode != 0:
            raise AssertionError(baseline.stderr)
        print("DRIVER ADMISSION PASS (production functions, host stubs)")
        for name, old, new in MUTANTS:
            if source.count(old) != 1:
                raise AssertionError(f"mutation anchor changed: {old}")
            result = run_variant(source.replace(old, new, 1), work)
            if result.returncode != 1 or not result.stderr.startswith("FAIL "):
                raise AssertionError(f"surviving or crashed driver mutant {name}: {result}")
            print(f"KILLED {name}: {result.stderr.strip()}")
        print(f"DRIVER MUTATION: {len(MUTANTS)}/{len(MUTANTS)} killed")


if __name__ == "__main__":
    main()
