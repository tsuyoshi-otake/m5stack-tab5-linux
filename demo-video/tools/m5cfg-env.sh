#!/bin/sh
# m5cfg-env.sh WORKDIR
#
# Runs the repository's real m5-config in its panel (touch) mode on a PC, so
# the demo can replay the bytes the menu really draws.  The board around it is
# stubbed the way linux/tests/test-m3-lab-m5-config.sh does it: the boot drive
# is a tar file behind stand-in mount/umount, a loop plays bootsyncd's "saved"
# hash, and m5-key is a stand-in that takes its events ("T row col" taps,
# "K char" keys) from WORKDIR/key.ev -- capture-m5config.py writes them.
#
# Only three paths that the script reads directly are redirected (the device
# tree model, the sound device and its test tool), so the main menu shows the
# entries a Tab5 has.  Everything that is drawn comes from the unmodified
# menu code.
set -u

work=$1
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd)
tool="$repo/linux/m3-lab/rootfs-overlay/usr/bin/m5-config"
tclib="$repo/linux/m3-lab/rootfs-overlay-tab5/usr/lib/board/textcolor.sh"

rm -rf -- "$work"
mkdir -p "$work/bin" "$work/run" "$work/pub" "$work/mnt" "$work/etc-board" \
	"$work/home-m5/.ssh" "$work/home-root/.ssh" "$work/seed" "$work/fake/snd" \
	"$work/bl/backlight" "$work/udc/udc0/device/udc/udc0/gadget/lun0"

cat > "$work/bin/mount" <<EOF
#!/bin/sh
opts=\$4 img=\$5 dir=\$6
tar -xf "\$img" -C "\$dir" || exit 1
case "\$opts" in *rw*) echo "\$img" > "$work/rw-mount" ;; esac
exit 0
EOF
cat > "$work/bin/umount" <<EOF
#!/bin/sh
if [ -f "$work/rw-mount" ]; then
	read -r img < "$work/rw-mount"
	rm -f "$work/rw-mount"
	tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u=rwX,go= \
		-cf "\$img" -C "\$1" . || exit 1
fi
rm -rf "\$1"/* "\$1"/.[!.]* 2>/dev/null
exit 0
EOF
# m5-key stand-in: says it is waiting, then hands over the driver's event.
cat > "$work/bin/m5-key" <<EOF
#!/bin/sh
[ "\$1" = probe ] && exit 0
: > "$work/key.wait"
while [ ! -s "$work/key.ev" ]; do sleep 0.03; done
IFS= read -r ev < "$work/key.ev"
rm -f "$work/key.ev" "$work/key.wait"
[ "\$ev" = QUIT ] && exit 1
printf '%s\n' "\$ev"
EOF
printf '#!/bin/sh\nexit 0\n' > "$work/bin/tab5-rails"
printf '#!/bin/sh\nexit 0\n' > "$work/bin/ble-kbd"
printf '#!/bin/sh\nexit 0\n' > "$work/fake/pcm-sine"
chmod +x "$work/bin/"* "$work/fake/pcm-sine"

# The boot drive of a freshly installed Tab5 in SoftAP mode (example values).
{
	printf 'hostname=tab5\n'
	printf 'wifi_mode=ap\n'
	printf 'text_color=amber\n'
	printf 'brightness=30\n'
} > "$work/seed/config.txt"
{
	printf 'device_id=C0DE\n'
	printf 'password=example-pass\n'
	printf 'root_password=example-root\n'
	printf 'ssid=m5-C0DE\npsk=example-psk1\n'
} > "$work/seed/credentials.txt"
printf 'network={\n\tssid="m5-C0DE"\n\tmode=2\n\tpsk="example-psk1"\n}\n' \
	> "$work/seed/wpa_supplicant.conf"
img="$work/pub/boot.img"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u=rwX,go= \
	-cf "$img" -C "$work/seed" .
cp "$work/seed/config.txt" "$work/seed/credentials.txt" "$work/seed/wpa_supplicant.conf" "$work/pub/"
: > "$work/udc/udc0/device/udc/udc0/gadget/lun0/file"

printf 'M5Stack Tab5\n' > "$work/fake/model"
: > "$work/fake/snd/pcmC0D0p"
printf '307\n' > "$work/bl/backlight/brightness"
printf '1024\n' > "$work/bl/backlight/max_brightness"
printf 'ip_address=192.168.4.1\n' > "$work/run/status.txt"

sed -e "s#/sys/firmware/devicetree/base/model#$work/fake/model#g" \
    -e "s#/dev/snd/pcm\\*#$work/fake/snd/pcm*#g" \
    -e "s#/usr/bin/pcm-sine#$work/fake/pcm-sine#g" \
    "$tool" > "$work/m5-config"

# bootsyncd stand-in: publishes the hash of the image it has "saved", and --
# as the board does after a save -- the drive's settings files, which is what
# the menu headers read back.
( last=""
  while [ ! -f "$work/stop" ]; do
	sum=$(md5sum "$img" 2>/dev/null | cut -d' ' -f1)
	if [ -n "$sum" ] && [ "$sum" != "$last" ] && [ ! -f "$work/rw-mount" ]; then
		rm -rf "$work/pubx"
		mkdir -p "$work/pubx"
		if tar -xf "$img" -C "$work/pubx" 2>/dev/null; then
			for f in config.txt credentials.txt wpa_supplicant.conf; do
				[ -f "$work/pubx/$f" ] || continue
				cp "$work/pubx/$f" "$work/pub/$f.new" && mv -f "$work/pub/$f.new" "$work/pub/$f"
			done
			last=$sum
		fi
	fi
	[ -n "$sum" ] && printf '%s\n' "$sum" > "$work/run/.boot-flash-md5.new" &&
		mv -f "$work/run/.boot-flash-md5.new" "$work/run/.boot-flash-md5"
	sleep 0.3
  done ) &
saver=$!
trap 'kill "$saver" 2>/dev/null' EXIT

PATH="$work/bin:$PATH"
export PATH
export M5CFG_RUN_DIR="$work/run" M5CFG_BOOT_IMG="$img" M5CFG_TMP="$work/pub"
export M5CFG_ETC_BOARD="$work/etc-board" M5CFG_BOOT_MNT="$work/mnt"
export M5CFG_HOME_M5="$work/home-m5" M5CFG_HOME_ROOT="$work/home-root"
export RUN_SYSTEM_CLASS_UDC_ROOT="$work/udc" M5CFG_SAVE_WAIT=5 M5CFG_ASSUME_ROOT=1
export M5CFG_SPIN=50 M5CFG_FLASH_SPIN="${M5CFG_FLASH_SPIN:-60000}" M5CFG_APPLY_WAIT=0
export M5CFG_BLE_BONDS="$work/ble-bonds.dat" M5CFG_BLE_KBD="$work/bin/ble-kbd"
export M5CFG_FBCON_ROTATE="$work/no-fbcon-rotate" M5CFG_VT_PARAMS="$work/no-vt-params"
export M5CFG_FORCE_TOUCH=1 M5CFG_M5_KEY="$work/bin/m5-key" M5CFG_STTY=true
export M5CFG_TEXTCOLOR_LIB="$tclib" M5CFG_BLDIR="$work/bl" M5CFG_RAILS="$work/bin/tab5-rails"
export M5CFG_STATUS_TXT="$work/run/status.txt"

sh "$work/m5-config" menu </dev/null
rc=$?
: > "$work/stop"
exit $rc
