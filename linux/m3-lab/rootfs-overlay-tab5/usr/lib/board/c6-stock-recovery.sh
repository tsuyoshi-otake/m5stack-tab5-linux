# Sourced only by S40network for the Tab5 recovery commands (#46).
# Do not source the bundle manifest: it is untrusted input.
c6_stock_fail() { echo "C6 recovery: $*" >&2; return 1; }

c6_stock_number() {
	case "$1" in ''|0|0*|*[!0-9]*|?????????*) return 1 ;; esac
	[ "$1" -le 4194304 ]
}

c6_stock_hash_file() {
	_c6_h=$(sha256sum "$1") || return 1
	[ "${_c6_h%% *}" = "$C6_STOCK_SHA" ] || return 1
	_c6_n=$(wc -c < "$1") || return 1
	[ "$_c6_n" -eq "$C6_STOCK_BYTES" ] 2>/dev/null || return 1
	# Reject non-app images before stopping the radio, even when the
	# manifest contains a matching hash. Kernel repeats this check.
	_c6_header=$(hexdump -n 36 -v -e '1/1 "%02x"' "$1") || return 1
	case "$_c6_header" in
		e9??????????????????????0d00????????????????????????????????????3254cdab) return 0 ;;
		*) return 1 ;;
	esac
}

c6_stock_bundle() {
	_c6_dir=$1
	case "$_c6_dir" in /*) ;; *) _c6_dir="$PWD/$_c6_dir" ;; esac
	C6_STOCK_IMAGE="$_c6_dir/network_adapter.bin"
	[ -f "$C6_STOCK_IMAGE" ] && [ -f "$_c6_dir/restore.conf" ] ||
		{ c6_stock_fail "missing network_adapter.bin or restore.conf"; return 1; }
	{
		IFS= read -r _c6_format &&
		IFS= read -r _c6_sha &&
		IFS= read -r _c6_bytes &&
		IFS= read -r _c6_slot &&
		{ _c6_extra=; ! IFS= read -r _c6_extra && [ -z "$_c6_extra" ]; }
	} < "$_c6_dir/restore.conf" ||
		{ c6_stock_fail "invalid manifest"; return 1; }
	case "$_c6_format$_c6_sha$_c6_bytes$_c6_slot" in *"$(printf '\r')"*)
		c6_stock_fail "restore.conf has CRLF line endings; prepare the bundle again"
		return 1 ;;
	esac
	[ "$_c6_format" = "format=tab5-c6-stock-v1" ] ||
		{ c6_stock_fail "unsupported manifest format"; return 1; }
	case "$_c6_sha" in sha256=*) C6_STOCK_SHA=${_c6_sha#sha256=} ;;
		*) c6_stock_fail "manifest line 2 is not sha256="; return 1 ;; esac
	case "$_c6_bytes" in bytes=*) C6_STOCK_BYTES=${_c6_bytes#bytes=} ;;
		*) c6_stock_fail "manifest line 3 is not bytes="; return 1 ;; esac
	case "$_c6_slot" in slot_bytes=*) C6_STOCK_SLOT=${_c6_slot#slot_bytes=} ;;
		*) c6_stock_fail "manifest line 4 is not slot_bytes="; return 1 ;; esac
	case "$C6_STOCK_SHA" in *[!0-9a-f]*)
		c6_stock_fail "digest must be lower-case hex"; return 1 ;; esac
	[ "${#C6_STOCK_SHA}" -eq 64 ] &&
		c6_stock_number "$C6_STOCK_BYTES" &&
		c6_stock_number "$C6_STOCK_SLOT" &&
		[ "$C6_STOCK_BYTES" -ge 288 ] &&
		[ "$C6_STOCK_BYTES" -le "$C6_STOCK_SLOT" ] ||
		{ c6_stock_fail "invalid digest, length or slot size"; return 1; }
	c6_stock_hash_file "$C6_STOCK_IMAGE" ||
		{ c6_stock_fail "app header, size or SHA-256 mismatch"; return 1; }
}

c6_stock_status() {
	C6_STOCK_RESULT=
	IFS= read -r C6_STOCK_RESULT < "$C6_STOCK_PARAM/stock_ota_result"
}

# Reserve the network and stage a private, verified copy of the app, so
# that no OTA depends on removable media or the network afterwards.  A
# NOMMU allocation or copy failure is a refusal.  Nothing is torn down
# here: every failure, and an interrupt, gives both reservations back.
c6_stock_stage() {
	net_acquire || { c6_stock_fail "network busy"; return 1; }
	# Nothing has been torn down yet: an interrupt while staging gives
	# both reservations back.  From the quiesce step on they stay.
	trap 'rm -rf "$C6_STOCK_DIR" "$NET_LOCK"; exit 130' HUP INT TERM
	umask 077
	if ! mkdir "$C6_STOCK_DIR"; then
		rm -rf "$NET_LOCK"
		trap - HUP INT TERM
		c6_stock_fail "cannot create $C6_STOCK_DIR; no OTA started"
		return 1
	fi
	if ! cp "$C6_STOCK_IMAGE" "$C6_STOCK_DIR/image.bin" ||
	   ! c6_stock_hash_file "$C6_STOCK_DIR/image.bin"; then
		rm -rf "$C6_STOCK_DIR" "$NET_LOCK"
		trap - HUP INT TERM
		c6_stock_fail "could not stage verified app; no OTA started"
		return 1
	fi
}

c6_stock_recovery() {
	C6_STOCK_PARAM=/sys/module/esp32_sdio/parameters
	C6_STOCK_DIR=$C6_STOCK_LOCK
	[ "$(id -u)" = 0 ] || { c6_stock_fail "root required"; return 1; }
	[ -z "${SSH_CONNECTION:-}${SSH_TTY:-}${SSH_CLIENT:-}" ] &&
		[ -t 0 ] && [ -t 1 ] ||
		{ c6_stock_fail "use local panel keyboard or USB-C serial, not SSH"; return 1; }
	_c6_tty=$(tty) || return 1
	case "$_c6_tty" in /dev/tty[0-9]*|/dev/ttyGS[0-9]*|/dev/console) ;; *)
		c6_stock_fail "not a local console: $_c6_tty"; return 1 ;; esac
	_c6_model=$(tr -d '\0' < /sys/firmware/devicetree/base/model) || return 1
	case "$_c6_model" in *Tab5*) ;; *) c6_stock_fail "Tab5 only"; return 1 ;; esac
	[ -w "$C6_STOCK_PARAM/stock_ota_request" ] && c6_stock_status &&
		[ "$C6_STOCK_RESULT" = 0 ] && c6_link_ok &&
		[ -e /sys/class/net/wlan0 ] ||
		{ c6_stock_fail "compatible NG SDIO link / idle OTA driver required"; return 1; }
	c6_stock_bundle "$2" || return 1
	echo "Bundle verified: $C6_STOCK_BYTES bytes, SHA-256 $C6_STOCK_SHA"
	echo "Operator-attested minimum OTA slot: $C6_STOCK_SLOT bytes"
	echo "This is NOT proof of stock firmware provenance or board compatibility."
	[ "$1" = c6-stock-restore ] || return 0

	drv=/sys/bus/platform/drivers/dw_mmc
	host=
	for _c6_host in "$drv"/*.mmc; do
		[ -e "$_c6_host" ] || continue
		[ -z "$host" ] || { c6_stock_fail "ambiguous MMC host"; return 1; }
		host=${_c6_host##*/}
	done
	[ -n "$host" ] && [ -w "$drv/unbind" ] && [ -w "$drv/bind" ] ||
		{ c6_stock_fail "C6 MMC host not available"; return 1; }

	echo "EXPERIMENTAL: confirm the official C6 SDIO app and original OTA layout."
	echo "Keep the P4 stock backup and USB-UART emergency recovery available."
	echo "Stable USB power required. Wi-Fi/BLE (including BLE keyboard) will stop."
	echo "After OTA END, restore P4 from PC over USB-C and verify stock Wi-Fi."
	printf 'Type RESTORE on the local keyboard to proceed: '
	IFS= read -r _c6_answer && [ "$_c6_answer" = RESTORE ] ||
		{ c6_stock_fail "cancelled"; return 1; }

	c6_stock_stage || return 1

	# Leave the reservation, image and log in /run for this boot once
	# network teardown begins. Do not automatically reset after a timeout.
	trap '' HUP INT TERM
	echo "Quiescing Wi-Fi and BLE..."
	[ ! -x /etc/init.d/S95blekbd ] || /etc/init.d/S95blekbd stop
	stop_udhcpd
	stop_wpa
	sig_if_running udhcpc TERM
	ifconfig wlan0 down || { c6_stock_fail "cannot stop wlan0; reboot Linux"; return 1; }
	net_tick 6
	for _c6_proc in wpa_supplicant udhcpd udhcpc ble-kbd; do
		if proc_running "$_c6_proc"; then
			c6_stock_fail "$_c6_proc still running; no OTA started; reboot Linux"
			return 1
		fi
	done
	echo "Rebinding C6 SDIO for one-shot OTA..."
	echo "$host" > "$drv/unbind" ||
		{ c6_stock_fail "unbind failed; no OTA started"; return 1; }
	c6_reset_pulse || { c6_stock_fail "reset failed; no OTA started"; return 1; }
	net_tick 3
	echo "$C6_STOCK_DIR/image.bin" > "$C6_STOCK_PARAM/stock_ota_request" ||
		{ c6_stock_fail "driver did not arm OTA"; return 1; }
	if ! echo "$host" > "$drv/bind"; then
		echo cancel > "$C6_STOCK_PARAM/stock_ota_request" 2>/dev/null || true
		c6_stock_fail "bind failed; inspect OTA status before any reset"
		return 1
	fi

	c6_stock_poll 60 900
}

# Polling is deliberately separate from hardware setup: host tests inject
# read/cancel/tick functions. Exit 0 means acknowledged END only.
c6_stock_read_bytes() {
	IFS= read -r _c6_done < "$C6_STOCK_PARAM/stock_ota_bytes"
}

c6_stock_cancel() {
	echo cancel > "$C6_STOCK_PARAM/stock_ota_request" 2>/dev/null
}

c6_stock_poll() {
	_c6_wait=0
	_c6_last=
	while c6_stock_status; do
		_c6_done=
		c6_stock_read_bytes || _c6_done=unknown
		_c6_now="$C6_STOCK_RESULT:$_c6_done"
		if [ "$_c6_now" != "$_c6_last" ]; then
			echo "OTA state=$C6_STOCK_RESULT bytes=$_c6_done/$C6_STOCK_BYTES"
			echo "$_c6_now" >> "$C6_STOCK_DIR/progress.log"
			_c6_last=$_c6_now
		fi
		case "$C6_STOCK_RESULT" in
			3)
				[ "$_c6_done" = "$C6_STOCK_BYTES" ] ||
					{ c6_stock_fail "unexpected byte count; verification required"; return 1; }
				echo "OTA END acknowledged; stock boot NOT yet verified."
				echo "Wait for C6 restart, then restore P4 via USB-C and test Wi-Fi."
				return 0 ;;
			1)
				if [ "$_c6_wait" -ge "$1" ]; then
					c6_stock_cancel &&
						{ c6_stock_fail "no boot event; OTA cancelled"; return 1; }
				fi ;;
			2) ;;
			-*) c6_stock_fail "OTA failed ($C6_STOCK_RESULT); inspect dmesg"; return 1 ;;
			*) c6_stock_fail "unknown OTA state; inspect before any reset"; return 1 ;;
		esac
		[ "$_c6_wait" -lt "$2" ] ||
			{ c6_stock_fail "OTA still unconfirmed; do NOT reset while state=2"; return 1; }
		net_tick 1
		_c6_wait=$((_c6_wait + 1))
	done
	c6_stock_fail "lost OTA status; do NOT reset without investigation"
}
