# Tab5 SoftAP and BLE keyboard reconnect, 2026-12-18

[Issue #100](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/issues/100)
covers DHCP recovery and continued service to an existing station. This
test used one Tab5 running v0.8.11, a Stamp-P4 running v0.6.10 and a
Windows PC with a separate USB Wi-Fi adapter. The Tab5 held a keyboard
bond. The keyboard was disconnected.

## Cause and scope

While it waited for the keyboard, the C6 performed passive BLE scans for
30 ms every 60 ms. Linux calls this background scanning. Its default window
takes half the interval on a radio shared with Wi-Fi. The resulting packet
loss affected the existing station even with DHCP running continuously.
It also occurred before the PC joined and after it left. The PC's burst
of ARP requests during association made this a useful stress case.

On channel 11 with the AP capped at 11 dBm, 13 of 61 monitored pings
failed. The paired Linux packet records showed 12 missing requests and
one missing reply. In a reverse test, the Stamp received the request
and sent a reply that the Tab5 did not receive. Both neighbor tables had
the correct MAC addresses when losses started in the no-fault control
on channel 6. A failed neighbor entry appeared later. The observations
locate the loss between the two Linux interfaces. They cannot distinguish
an over-the-air loss from a discard inside the radio or transport.

Disabling the idle Bluetooth controller eliminated the losses. Reducing
only the passive scan duty while keeping the keyboard daemon armed did
the same. Returning to the previous timings brought the losses back.
The two boards kept their original firmware throughout.

[The fix](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/commit/1da5114c7569ad3afc76bce06db6a16b3b1906b3)
sets the background scan interval and window before the keyboard daemon
arms auto-connect, including after a controller returns. The Linux
management parameters are 0x000d and 0x000e, in 0.625 ms units. The
controller receives a passive scan for 11.25 ms every 320 ms, about
3.5% of the interval. Discovery and connection scan settings stayed at
18/18 and 96/96 units. The daemon still requests automatic reconnection
if the kernel rejects the timing change. A keyboard that advertises
infrequently may take longer to be noticed. We did not measure key input
or reconnect time with a physical keyboard.

## Measurements

| Trial | BLE background scan | Channel | AP limit | UDP 67 returned | AP active | Stamp ping | Reverse ping |
|---|---|---:|---:|---:|---:|---:|---:|
| No DHCP outage | Original | 11 | 8 dBm | — | — | 86/88 | 3/3 |
| Baseline | Original | 11 | 11 dBm | 6.58 s | 15.08 s | 48/61 | 2/3 |
| Bluetooth off | Off | 11 | 11 dBm | 6.56 s | 16.00 s | 134/134 | 3/3 |
| Timing change in RAM | Short | 11 | 11 dBm | 6.66 s | 20.02 s | 139/139 | 3/3 |
| Original timing restored | Original | 11 | 11 dBm | 6.58 s | 13.20 s | 88/93 | 3/3 |
| Timing change in RAM | Short | 6 | 8 dBm | 6.59 s | 19.00 s | 151/151 | 3/3 |
| Candidate A | Short | 6 | 8 dBm | 6.66 s | 18.03 s | 158/159 | 3/3 |
| Candidate B | Short | 6 | 8 dBm | 6.61 s | 17.09 s | 162/163 | 3/3 |
| Candidate C | Short | 11 | 11 dBm | 6.59 s | 16.14 s | 164/164 | 3/3 |
| Candidate D with TCP | Short | 6 | 8 dBm | 6.59 s | 18.95 s | 173/173 | 3/3 |
| Candidate E with TCP | Short | 6 | 11 dBm | 6.67 s | 13.31 s | 154/154 | 3/3 |

Candidates A through E ran the same binary. Across the five trials,
811 of 813 monitored pings succeeded. The first two trials failed the
extra zero-loss check once each. In A, the AP received the request and
sent the reply but the station did not receive it. In B, the request
did not reach the AP. The next probe succeeded in each case and there
was no sustained outage. The AP recorded 89 and 124 PC ARP requests,
respectively, in the one-second windows around those events. The second
window uses the median packet time offset between the two board clocks.
These observations do not establish what caused the two isolated losses.

For D and E, the Stamp also opened one TCP connection to an echo listener
bound to the isolated AP. It sent numbered four-byte records with a 970 ms
pause after each echo. The listener accepted once and the client had no
reconnect path. Both endpoints logged every sequence number from before
the DHCP outage until at least 30 seconds after the PC left. D completed
133 round trips with a maximum of 165 ms. E completed 118 with a maximum of 67 ms. See the
[TCP measurements](tcp.csv).

The PC obtained a second, distinct address in every completed trial in the
table. It received an SSH banner over the test adapter at lease acquisition
and three more times during each trial. No authentication was attempted.
We verified both addresses in the AP's active lease file. The AP interface
index, WPA process and supervisors stayed unchanged. During fault injection
only the DHCP child changed. The Stamp retained its address, interface
index, WPA process and DHCP client.

These are sequential probes with a 650 ms wait after each result. Each
timeout took about five seconds, so impaired runs have fewer samples.
The [trial totals](runs.csv) and [per-ping records](pings.csv) include
all completed instrumented comparisons. The additional final ping in each
direction is included in the packet comparisons and excluded from the
monitored and reverse ping columns. Earlier setup attempts included a PC
association failure and a lease timeout. A channel 1 test and a test
limiting the Stamp to 8 dBm failed before two stations joined. Those
attempts are outside the comparison. The tests do not establish reliability
on every channel or guarantee zero loss under arbitrary traffic.

## Reproduction

1. Keep a separate console to each board. Use an isolated WPA2 SoftAP,
   temporary credentials and RAM-backed lease and configuration files.
   Leave the Stamp power setting on auto. Ensure the bonded keyboard
   is disconnected. Record the HCI scan commands and the management
   defaults. The original interval/window pair is 96/48. The short
   pair is 512/18. Check that passive scanning is enabled.
2. Join the Stamp first. Record the AP interface, process identities,
   original lease and both neighbor tables. Start repeated one-shot pings
   to the AP. Record ARP, DHCP and ICMP metadata at both Linux interfaces
   using packet sockets without promiscuous mode. Match ICMP by direction,
   identifier and sequence.
3. For the outage, pause only the DHCP supervisor. Terminate its child,
   check that UDP 67 closed and run the installed startup readiness
   branch to record `AP_DHCP_FAILED`. Resume the supervisor with cleanup
   armed even on errors. Observe the listener and wait for bootsyncd
   to restore `AP_ACTIVE` without manually requesting a refresh.
   Both recovery times start at fault injection.
4. Join the USB adapter, verify both leases and check TCP port 22 with
   the source bound to the new address. Ping the original station from
   the AP three times. Release the PC lease, disconnect the adapter and
   continue probing the original link. Trial timestamps in the CSV files
   start when the Stamp is ready. The PC lease timestamp includes the
   first SSH banner check.
5. Restore the original services and network roles. Verify scan timings,
   pairing data, file hashes, transmit settings, SSH and the PC's primary
   route. Keep user configuration, credentials and radio identifiers out
   of the measurements.

## Build verification

[Host CI](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/actions/runs/50192111562)
passed all 52 test scripts, including the BLE management command, rejection,
failure, timeout and ordering checks.
The [build-only run](https://github.com/tsuyoshi-otake/m5stack-tab5-linux/actions/runs/50192112948)
built the fix from the same revision. We checked the hashes of all five
packaged files, compared the root filesystem in the ZIP to the corresponding
bytes of the 16 MiB image and extracted `/usr/bin/ble-kbd`. Its SHA-256 was
`7ca744cf6c6d5bdb21a0493d77d1567870d0b76d108cced8e52ebeb861d78310`.

For the candidate trials we stopped the stock daemon with zero BLE links,
powered down the Bluetooth controller and ran that executable from RAM.
At startup the original background defaults were still 96/48. We observed
the candidate issue passive scan parameters of 512/18 followed by scan
enable, confirmed the values independently with the Linux management API
and checked that kernel auto-connect remained armed. We did not change the
scan defaults from the test harness in any candidate trial. After each
trial we stopped the RAM copy and verified the original daemon, settings
and bond file. The boards still run their original releases.
