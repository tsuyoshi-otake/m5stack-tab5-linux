# Tab5 NOMMU working set, 2026-12-14

Tested the [development sources](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/commit/10aec48a8b1f3b474b6639090f11c847365c602a) alongside [v0.8.3](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/releases/tag/v0.8.3) on a Tab5 in station mode. The board stayed on its released firmware. Temporary files were kept on the RAM disk. No system or user partition was flashed.

## Settings tool

| Operation | v0.8.3 | Development build | Saved |
| --- | ---: | ---: | ---: |
| `m5-config get` or `list` | 1,456 KiB | 604 KiB | 852 KiB |
| `m5-config set` at validation | 1,456 KiB | 916 KiB | 540 KiB |
| Opening the settings menu | 1,460 KiB | 1,056 KiB | 404 KiB |

Each row shows the increase in `used` in `/sys/kernel/board/nommu_pool` over a reading immediately before launching the command from the serial console. A temporary copy of each script read the counters with shell builtins at the start of `do_get`, `do_list` and `menu_main`. For a write, the probe ran inside `do_set` with validation functions loaded. The request used an invalid `lp_period` and stopped before changing any file. The menu opened with standard input redirected from `/dev/null`. The figures are medians of three runs. Peak usage during a completed flash update was outside the scope of this measurement.

The keyboard layout dump matched the release. All samples had zero allocation failures and zero user-reserve denials. The system reserve remains 2 MiB in total and 1,200 KiB contiguous. The counters describe the dedicated 10 MiB process pool, which is separate from the kernel's `MemFree`.

## Boot drive monitor

The shell handles startup recovery and replaces itself with `/usr/lib/board/bootsyncd`. The native monitor checks write generations, USB ownership and network status. It runs the existing shell code on demand for imports, drive return and log rotation. The save worker checks the requested generation before copying and verifies the generation again before acknowledging the save.

### Resident memory

| Test | v0.8.3 | Development build |
| --- | ---: | ---: |
| Idle, no simulated wireless interface or USB controller | 900 KiB | 132 KiB |
| Idle, station up with an 11 dBm limit | 900 KiB | 144 KiB |

On the physical Tab5, a RAM-backed `chroot` contained the shell entry point, the normal libraries and a synthetic 256 KiB image. The development run also contained the bFLT program extracted from the build ZIP. The device continued running its normal services outside the test environment. The test substituted files for the driver's observation and ownership nodes. No production configuration, real USB backing file or flash writer was present inside the test environment.

For each sample, sum the address ranges in `/proc/<pid>/maps` that start inside either `region0` or `region1` reported by `/sys/kernel/board/nommu_pool`. The comparison uses the resident PID after startup. The shell that runs during an import temporarily consumes additional memory.

In the second condition the development PID stayed at 147,456 bytes in all 31 samples over 30 minutes. At minutes 1, 10, 20 and 28 the test issued new request numbers with the existing image hash. Each request was acknowledged with the expected number and hash, without a flash write. The largest free block stayed at 3,976 KiB in the logged samples. `alloc_fail`, `system_alloc_fail` and `user_denied` stayed at zero.

The board-wide pool grew by 56 KiB during the soak. From the first baseline to the end of the soak, the serial console shell's mappings grew by 200 KiB, equal to the net growth in the pool after the test daemon exited. The other resident processes were unchanged at the before and after snapshots. The soak used repeated serial commands, so the whole-pool change cannot be attributed to the test daemon.

### Functional checks

- Rejected stale requests and an eject-mode import while the mock host still owned the volume.
- Held the pending marker during an odd USB write sequence, then processed the even generation. Returned the simulated drive to a waiting editor after ejection.
- Confirmed that the no-save marker prevented persistence. A mock network handler received a hostname change and a late DHCP request.
- Ran the uninstrumented settings tool against synthetic data in RAM. A protected write returned 2 and preserved the old value. Reading a value and opening the main menu still worked with the editor, device and keyboard libraries deliberately absent.
- Verified the build revision, ZIP checksum, root filesystem checksum and installed scripts. The executable is 93,068 bytes with a 16 KiB stack.

| File | SHA-256 |
| --- | --- |
| Build ZIP | `c6fb59ab9fa6081dd07689d87d926acb490268efd8eab4797a79136628e0e6d2` |
| `/usr/lib/board/bootsyncd` | `c6613deafcac832853ba2688abf43c7c1e1a71a24a31200d8a3c4d14fc6f43c0` |

### Transfer observation

During the additional settings test, two invocations of `xxd -r -p … | gunzip` stalled on the released firmware while staging files over the serial console. Interrupting them reported `binfmt_flat` errno -4. Decoding and decompressing sequentially worked. This happened before launching the tested settings command. The [follow-up investigation](pipeline-memory-2026-12-14.md) reproduced the stall under kernel memory pressure and tested the boot settings on both boards.

## Verification

[Host CI](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/actions/runs/49195265377) passed all 38 tests. The native tests use a temporary directory and a mock worker. They exercise a quiet drive, a change during the settle interval, an in-progress write, bounded retries, a disconnected drive, immediate post-return changes and network recovery requests. Run `sh linux/tests/run-host-tests.sh` on Linux with a C compiler installed.

The on-board tests do not exercise a physical USB host racing with an edit, a power cut, or a complete boot into the development firmware. The validation image is a [manual Actions build](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/actions/runs/49195265164). No release tag was created.
