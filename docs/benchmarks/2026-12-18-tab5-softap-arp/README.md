# Tab5 SoftAP join traffic, 2026-12-18

[Issue #103](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/issues/103)
tracks isolated ping losses while a PC joins a Tab5 that already has a
Stamp-P4 station. The [earlier BLE change](../2026-12-18-tab5-softap/README.md)
addressed a longer interruption. This test retained that change.

## What reproduced

The joining PC in this setup queried addresses across the subnet
when DHCP gave it a /24. A burst reached 203 ARP requests in one second
in the three-join TCP control. The Tab5 observed 1,849 PC requests for
254 distinct targets. The Stamp observed 1,544 requests from that PC.
Two pings failed during separate bursts, each followed by a good ping.

| Trial | Probe | Last observation | PC ARP requests within ±0.5 s |
|---|---:|---|---:|
| Original A | 48 | Tab5 transmitted the reply | 89 |
| Original B | 47 | Stamp transmitted the request | 124 |
| Legacy /24 with TCP | 662 | Stamp transmitted the request | 89 |
| Legacy /24 with TCP | 1017 | Tab5 transmitted the reply | 118 |

The original observations used v0.8.11 with the new keyboard daemon in RAM.
The new runs used Tab5 v0.8.12 and Stamp-P4 v0.6.10. In the /24 TCP control,
the Stamp sent 1,480 probes and received 1,478 replies. Linux on the AP
received 1,479 probes and sent 1,479 replies. At the AP the median time
between observing a request and its reply was 1 ms and the maximum was
14 ms. Linux ICMP counters and the application agreed with the paired
packet records. Neither board reported additional interface errors,
drops or memory allocation failures during the monitored interval.
There were no consecutive losses. All 581 probes outside the PC join
sessions succeeded. The same TCP connection delivered all 154 replies.

These measurements identify a burst of local subnet discovery traffic as
a reproducible trigger in this setup. The packet records bound both
losses to the path between the Linux interfaces. They do not distinguish
airtime contention, a discard in either radio or loss in the transport to
the radio. A busy interval can also pass without a loss. The observations
describe one PC and its software configuration. Other clients may probe
different address ranges or ignore a supplied prefix.

## Change

New Tab5 configurations set `wifi_ap_prefix=27`. The AP and DHCP both
use `255.255.255.224`, with gateway and DNS at `192.168.4.1`. The pool
remains `.2` through `.20` with a maximum of ten leases. A /27 is the
smallest subnet that covers that whole pool. No ARP filtering, ping
retry, transmit power change or C6 firmware change is involved.

Existing configurations without the key retain /24. On a build with
this change, use `m5-config set wifi_ap_prefix 27` at the console to opt
in. Changing a running AP restarts it, so reconnect and renew leases.
For static clients use unique addresses from `.21` through `.30` with
the same mask, or use `wifi_ap_prefix=24` to retain the larger subnet.
Station mode ignores the key. Stamp factory templates stay unchanged.

## Hardware results

The three /27 candidate runs covered 11 PC joins and 3,217 successful
pings out of 3,217. The two 10 Hz runs also delivered all 305 TCP echoes.
The five-join BusyBox comparison reduced the number of PC ARP requests
seen by the AP from 2,893 to 42. Its maximum ping RTT fell from 354 ms
to 69 ms. This is a bounded verification on the reported hardware.
It cannot guarantee lossless Wi-Fi under all loads.

![PC association windows, observed ARP traffic, round trip times and the two missing echoes](timing.png)

The shaded bands cover PC association through disconnect. Counts in the
graph use the one-second window around each ping. The table reports the
busiest rolling second across the entire run. The three plotted trials
ran in the order /27, /24, /27. Each trial had three joins with TCP.
The table lists the keyboard-enabled runs in chronological order. RTT is the 95th
percentile in milliseconds during PC sessions. TCP counts are completed
sequences on the original connection.

| Software | Subnet | Probe | Joins | PC ARP requests | Peak/s | Ping replies/sent | RTT p95 | TCP |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Stock | /24 | BusyBox | 1 | 599 | 190 | 110/110 | 28.5 | — |
| Mask experiment | /27 | BusyBox | 1 | 7 | 3 | 117/117 | 40.4 | — |
| Stock | /24 | 10 Hz | 1 | 652 | 216 | 960/960 | 43.8 | — |
| Stock | /24 | 10 Hz | 3 | 1,820 | 225 | 1,450/1,450 | 56.2 | — |
| Stock | /24 | BusyBox | 5 | 2,893 | 221 | 285/285 | 37.2 | — |
| Candidate | /27 | 10 Hz | 3 | 20 | 3 | 1,440/1,440 | 25.0 | 150 |
| Candidate, key absent | /24 | 10 Hz | 3 | 1,849 | 203 | 1,478/1,480 | 57.2 | 154 |
| Candidate | /27 | BusyBox | 5 | 42 | 4 | 287/287 | 19.5 | — |
| Candidate, repeat | /27 | 10 Hz | 3 | 21 | 4 | 1,490/1,490 | 27.0 | 155 |

The [separate Bluetooth-off control](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/issues/103) is recorded on the issue.

The mask experiment changed only the interface and DHCP subnet in the
RAM copies. The candidate tests ran the [network script](../../../linux/m3-lab/rootfs-overlay/etc/init.d/S40network)
from the patch with the new key selected or absent. Both boards and the
PC returned to their original network roles after each run. The boards
retained their configuration and boot image hashes.

## Method and data

* Use the Tab5 as an isolated WPA2 SoftAP on channel 6, capped at 8 dBm.
  Connect the Stamp first. Keep the paired keyboard disconnected. The
  installed daemon uses passive BLE scans of 11.25 ms every 320 ms.
  Run the network service from RAM with private config, WPA, DHCP and
  lease paths. Record both wlan0 interfaces with packet sockets and
  snapshot Linux counters. Keep only ICMP identifiers and sequences,
  ARP types and last octets, DHCP direction and timing.
* Start the probes before pausing the DHCP supervisor and terminating
  its own child. Exercise the startup failure path, resume the supervisor,
  then wait for UDP port 67 and the watcher to restore `AP_ACTIVE`.
  Confirm that only the DHCP child changed. Use a spare Windows Wi-Fi
  adapter with a temporary profile. Let the PC generate its normal traffic.
  Verify both leases, check SSH from the new lease, ping in reverse, then
  release that lease and disconnect. For repeated joins leave about eight
  seconds between sessions. Continue monitoring after the last disconnect.
* Use the one-shot BusyBox ping about every 0.75 s or send single ICMP
  echo requests with a 56-byte payload every 100 ms. Neither probe
  retransmits. For TCP send a four-byte sequence number roughly once per
  second over one Stamp-to-Tab5 connection, with one accept, no reconnect
  and an exact echo check on each frame. Keep the same AP, WPA processes,
  station address and DHCP supervisor across the test. Verify the live
  masks and the DHCP file on candidate runs.
* Match ICMP ID and sequence at both endpoints. Count PC ARP requests
  on the AP within 500 ms either side of each AP request timestamp. For
  a missing request, estimate its time from the median cross-device
  offset for matched requests. Measure RTT on the Stamp. A trailing
  diagnostic ping in each direction is excluded from the monitor totals.
  No synchronized wall clocks are needed.
* [Runs](runs.csv) gives the per-run counts and the busiest rolling
  one-second ARP interval. [Pings](pings.csv) gives the sample order,
  elapsed milliseconds within the probe run, approximate PC session
  number (0 outside), PC ARP count, classification, AP processing time
  and RTT. Empty timing fields mean a packet was missing.
  [TCP](tcp.csv) gives one RTT per completed sequence. Percentiles use
  linear interpolation over successful samples. The host's join window
  includes association and DHCP. Timings near its boundaries are approximate.
