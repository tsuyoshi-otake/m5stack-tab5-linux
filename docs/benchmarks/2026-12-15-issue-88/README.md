# Tab5 pipeline startup under load

Measured on 2026-12-15 JST. One Tab5 as a station and one Stamp-P4 as a SoftAP. See the [other board](https://github.com/tsuyoshi-otake/m5stamp-p4-c6-linux/tree/v0.6.7/docs/benchmarks/2026-12-15-issue-88), [hardware log](../../../linux/tests/v0.8.8-hardware-validation-2026-12-15.md) and [Tab5 issue 88](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/issues/88).

## What changed

The 1,590 ms Tab5 round on the earlier release overlapped an automatic Wi-Fi power request. NOMMU pool use rose by 2,375,680 bytes. The old run did not record flash counters, so its exact split between the two costs is unknown.

The delay also reproduced after power configuration had finished. In a 1,990 ms Tab5 trace, 1,350 ms elapsed before the first marker in the child shell. The root device read 6,578 sectors during that interval. A single pass over the compressed data blocks of that BusyBox binary takes about 656 sectors. In the slowest long transfer the first check read 7,098 sectors and the next 119 read none. The command count stayed the same. The trace measures system-wide reads, so it cannot attribute every sector to one process.

With direct SquashFS decompression a missing adjacent page can force another read and decode of the same large block on a subsequent page read. Both images now use 32 KiB LZ4 blocks and keep the last decoded file block. This also reduces the buffer space required by the single decompressor and fragment cache. The estimated block storage falls from 5 × 128 KiB to 6 × 32 KiB, saving 448 KiB before overhead. The Tab5 root image grew from 5,116 to 5,356 KiB. Available RAM after hardware / software reset was 3068 / 3060 KiB before and 3492 / 3508 KiB after. These are snapshots.

Wi-Fi reconnects now use a small nl80211 helper for a configured cap. It sets the limit and checks the driver response. The startup script checks interface identity and link state again before acknowledging success. The readback reflects driver state. We did not measure radio output. The network lock, queued updates and retry handling remain in place. [Power samples](power.csv) cover six standalone requests per image. The median fell from 560 to 355 ms. The maximum observed increase in NOMMU pool use fell from 2,383,872 to 1,085,440 bytes and the PID delta fell from 12 to 6. Sampling can miss short peaks.

## Matched comparisons

| Workload | Version | Rounds | Median (ms) | P95 (ms) | Max (ms) | First rounds (ms) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Usual network | v0.8.7 | 360 | 270 | 370 | 480 | 480, 270, 360 |
| Usual network | v0.8.8 | 360 | 270 | 370 | 390 | 360, 270, 270 |
| 10 MiB each way | v0.8.7 | 360 | 410 | 520 | 1960 | 1960, 660, 500 |
| 10 MiB each way | v0.8.8 | 360 | 430 | 530 | 610 | 590, 450, 580 |
| 2.5 MiB each way, traced | v0.8.7 | 120 | 460 | 860 | 1990 | 530, 1530, 860, 1990, 720, 1450, 970, 1980, 620, 1530 |
| 2.5 MiB each way, traced | v0.8.8 | 120 | 450 | 580 | 680 | 550, 570, 490, 470, 600, 580, 580, 560, 540, 580 |

Tab5 read 7,098 / 656 / 610 sectors in the first rounds of the three long transfers on the earlier release. With the changes the counts were 278 / 0 / 894. In the ten shorter traced sets the maximum first-round count fell from 6,578 to 48. The first traced round took over a second in five sets before the change and zero afterwards. The usual-network P95 stayed at 370 ms. During long transfers the median rose by 20 ms and P95 rose by 10 ms. The longest round fell from 1,960 to 610 ms.

The Tab5 station on its usual network counted 37 RX drops with 14,034 packets before and 38 with 12,827 packets after. Background traffic varied. The 19 completed peer-to-peer transfer tests on the new images had zero additional interface drops on both boards.

P95 is the nearest rank over all rounds in a row. No warm-up round was dropped. The trace rows include instrumented commands and should only be compared with each other. Individual sets of 12 have a nearest-rank P95 equal to their maximum. Within a series the cache may persist from one set to the next. A first round is the first command after preparing a fresh load. Previous commands since boot can leave data cached.

## CPU time under continuous traffic

The three 10 MiB sets on the previous release had a median of 1,886 dw-mci interrupts/s and 3,145 context switches/s during profiling. The three additional 10 MiB sets on the new release had 2,195 interrupts/s and 3,841 context switches/s. Both CPUs were almost fully busy. Across the pair the median transfer window fell from 87 to 85 seconds. More network work coincided with the remaining latency. These observations alone cannot establish the cause. A comparison at a controlled packet rate would separate traffic intensity from changes to the firmware.

## Additional stress and one interrupted transfer

- Three more 120-round sets with fresh associations and 10 MiB in each direction had median / P95 / maximum of 430 / 550 / 750 ms. First rounds took 660, 420, 500 ms. These sets use the original transfer observer schedule.
- For each of three 30-round sets we transferred 4 MiB each way and requested the configured Tab5 power limit in the background with `/etc/init.d/S40network apply wifi_txpower` before rounds 1, 7, 13, 19 and 25. The requested lead times were 0, 140 and 250 ms by set. Actual overlap depends on scheduling. This board recorded 450 / 790 / 1030 ms for median / P95 / maximum and 1030, 820, 790 ms for the three first rounds.
- All 15 requests logged driver confirmation. On Tab5 the simultaneous first request took the pipeline to 1,030 ms. Two earlier attempts on the old image failed to launch commands during forced contention, once at work directory creation and once during hashing and cleanup. These failures do not give a reliable failure rate.
- One additional 10 MiB trial on the new images ended with two incomplete TCP streams. Both boards finished all 120 pipeline checks, which are preserved in [interrupted.csv](interrupted.csv) outside the completed-transfer distributions. On reassociation DHCP did not complete. Restarting Stamp-P4 restored service. The subsequent six full-size transfers passed. The cause is still open in [Stamp-P4 issue 102](https://github.com/tsuyoshi-otake/m5stamp-p4-c6-linux/issues/102).

## How to reproduce

1. Copy [check-pipeline.sh](../../../linux/tools/check-pipeline.sh) and [profile-pipeline.sh](../../../linux/tools/profile-pipeline.sh) to a private working directory on each board. Use the same scripts on both versions. Run from the serial console, for example `sh profile-pipeline.sh ./check-pipeline.sh 120 load io`. The optional `io` argument adds sector and read-time deltas without starting a separate program inside the timed command.
2. The harness creates 1,408 KiB under /tmp and 288 KiB under /run, syncs and runs one busy worker on a two-core system. The timed command includes starting the shell, creating input, two pipelines, content and digest comparisons, and cleanup. Timestamps come from /proc/uptime at 10 ms resolution. Use the usual access point for Tab5 and leave Stamp-P4 without a client for three baseline sets.
3. For transfers, associate Tab5 with Stamp-P4 at the normal 5 MHz SDIO setting. Start one TCP receiver on each device. Send the specified amount of zero data from each peer with dd and nc, checking the full receive digest with md5sum. Start the pipeline loops on both boards while the streams run. Allow 150 seconds to send and 155 seconds to receive. Reassociate for each 10 MiB set. Keep the association for the ten 2.5 MiB sets after confirming the power request finished.
4. For the ten short sets use 12 rounds and instrument only rounds 1 and 2. The lab harness added shell builtins to read uptime and fields 3 and 4 of /sys/class/block/mtdblock0/stat before shell launch, on child entry, after each step and on return. Markers went to stderr. Input always came from the original script. The first two rounds include the cost of these probes. Per-round interface counters and the last PID from /proc/loadavg were sampled outside the timed command. The stock profiler provides the basic time and flash measurements.

## Files

- [summary.csv](summary.csv) and [rounds.csv](rounds.csv) contain per-set statistics and individual timings. `original` and `fixed` refer to v0.8.7 and v0.8.8. `repeat` and `fixed-overlap` are extra tests of v0.8.8. Empty cells mean the counter was not sampled. The reapply flag marks an explicit Tab5 request.
- [stages.csv](stages.csv) records the first two traced rounds of each set, including the time from launch to the first child marker (`enter`). Sector units are 512 bytes. Read-time counters are device accounting and can differ from elapsed time.
- [first.csv](first.csv) records memory and reclaim counters from load preparation to completion of the first command. On the old Tab5 one traced set recorded 48 pages scanned directly across the full test interval. No direct scans or normal-zone allocation stalls were added in the completed new-image profiles.
- [activity.csv](activity.csv) gives CPU usage and counter rates for the profiling window, including load setup and cleanup. The dw-mci count includes SDIO transfer completions. It is not a radio packet count.
- [transfer.csv](transfer.csv) counts both payloads once per pair. Each completed transfer matched both digests. TCP retransmits are system counters. The first three successful `fixed-dual` windows include extra end-of-run observation, about 4–5 seconds. Compare `original-dual` with `repeat-dual` for similar sampling. Window rates include harness overhead.
- [link.csv](link.csv) records pings, SSH protocol banners and log checks after transfer groups. SSH timings include client startup. These checks do not test authentication.
