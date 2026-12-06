# Experimental Tab5 C6 stock recovery (#46)

**Do not use on a production board or on an unknown firmware layout.**
This is a lab candidate, not a validated factory restore. It sends a
standalone ESP32-C6 application to the existing NG OTA endpoint over
SDIO. It does not erase or restore the C6 bootloader, partition table,
NVS, PHY, eFuses or the P4 flash. There is no claim of exact full-flash
restoration or power-loss safety.

## Before the first board test

1. Keep the original 16 MiB P4 flash readback (two matching reads as in
   the README), and have the official C6 ISP/USB-UART recovery method
   available: [M5Stack factory C6 restore](https://docs.m5stack.com/en/guide/tab5/c6_wifi_restore).
2. Obtain the official **Tab5 ESP32-C6 Wi-Fi SDIO** firmware from
   M5Burner. Identify the standalone MCU app and its exact trusted digest.
   Merged images, bootloader images, P4 images and arbitrary C6 firmware
   must NOT be used. No official binary is redistributed here.
3. Verify the **original C6 partition layout on the actual board**
   (e.g. an original readback or separately verified matching factory
   partition table), bootloader/IDF/secure boot settings, OTA slot
   sizes, NVS/PHY requirements, and protocol/version compatibility with
   the P4 stock backup. The existing MCU-to-NG updater writes an app;
   the upstream NG default partition CSV is NOT evidence of the table
   on your Tab5. If this evidence is unavailable, stop before OTA.
   Record the smaller of the two actual OTA slot capacities in bytes.
4. Use the locked esptool image_info command on the app and review the
   project/version/chip. On the PC, prepare a bundle (replace values
   with checked evidence):

   ```sh
   python3 tools/prepare-tab5-c6-stock.py official-c6-app.bin c6-stock \
       --sha256 ACTUAL_TRUSTED_APP_SHA256 --slot-bytes ACTUAL_MIN_OTA_SLOT_BYTES
   ```

   The tool checks the ESP app format, chip ID, app descriptor, segment
   bounds, checksum, optional appended hash, trusted SHA-256 and size.
   It does not independently prove M5Stack provenance or compatibility.
   Copy the resulting directory onto locally mounted USB/microSD storage.

## Test on a local console

Build and flash the **candidate Linux image** including the new driver
patch; do not use an old release. Use stable USB power and a physical
keyboard/panel console or USB-C serial as root. No SSH or BLE keyboard
for the destructive step. Close other configuration and network tools.

```sh
m5-config check-c6 /mnt/c6-stock
m5-config restore-c6 /mnt/c6-stock
```

The Recovery (experimental) menu invokes the same path. A physical
keyboard is needed to type RESTORE. The check command performs no flash
writes. The restore command stages a private copy, verifies its size and
hash, reserves network recovery, stops Wi-Fi/BLE, unbinds the existing
C6-only DW MMC host, resets the C6, arms a **one-shot** driver request,
and rebinds. The boot event executes the NG OTA start/write/end commands
on the existing separate events workqueue.

Driver status: 0 idle, 1 armed, 2 writing, 3 OTA END acknowledged,
negative error. Read
`/sys/module/esp32_sdio/parameters/stock_ota_result` and
`stock_ota_bytes`. Progress is also recorded in
`/run/.c6-stock-restore/progress.log` (volatile). The reservation stays
until P4 reboot so link-watch cannot interfere, and bootsyncd defers its
own reboots (boot-drive factory reset, staged boot image) meanwhile. If state is 2, do not
reset, rebind, or power off; a polling timeout is not proof of failure.
No automatic retry is attempted. For a cancelled/unarmed attempt or
confirmed pre-commit failure, inspect logs and reboot Linux only when no
OTA remains in progress. An ambiguous END response needs investigation;
do not assume the NG app is still selected.

State 3 means the C6 acknowledged END, NOT that MCU started correctly.
Wait for C6 restart; then use USB-C on the PC to restore the original
P4 image following README. Verify the stock P4 boots, scans, connects
to Wi-Fi, passes traffic, and repeats after reboot/power cycle; BLE if
supported. If C6 cannot boot or respond, follow the official USB-UART
procedure. Keep the stock backup, serial logs, exact firmware hashes,
partition evidence and result in issue #46. Hardware verification is
outstanding; do not label the feature production-ready.

## Lab test matrix

- Check-only valid candidate, missing file, wrong SHA, wrong chip,
  bootloader/full flash image, truncated image, wrong slot capacity.
- Local console only; reject SSH, nonroot, unsupported board, busy
  network, missing driver, absent C6, duplicate requests.
- Confirm no resets during OTA from S40network or bootsyncd.
- Confirm END acknowledgement and byte count; verify stock P4/MCU after
  actual power cycle; then re-install NG using the existing MCU updater.
- On a spare board with ISP recovery ready: interrupt transfer, fail
  BEGIN/WRITE/END, lose link, and power loss. Record whether NG remains
  bootable or ISP recovery is required; no guarantee before testing.

## Host-side safety gates

The network acquisition guard serializes stale lock reclamation and start/stop/apply. A contender retries a guard that is held for a moment; an abandoned guard still fails closed until reboot, and `S40network apply` then says so on the console instead of dropping requests silently; never remove it during an ambiguous OTA. `start` and `stop` hand the lock on to requests queued while they ran. An interrupt while the app is being staged (before any teardown) releases both reservations; from the quiesce step on they stay. While the reservation exists bootsyncd does not reboot the P4 for a factory reset or a staged boot image; it logs the deferral and the reboot is left to the operator. The recovery reservation remains until reboot even if the caller dies, and the link/SoftAP watch checks it separately. The app header is checked on the PC, on the board before network teardown, and again before OTA BEGIN.

The host-side test suite includes explicit-state model checking, fault injection and targeted mutation tests (see the safety review linked from PR #47). These are not a proof of the kernel/SDIO implementation, physical flash behavior, or the actual factory image compatibility. Do not start destructive tests before the candidate build and the preconditions above are verified.
