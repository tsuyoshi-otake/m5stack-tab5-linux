# m5-config touch text entry (#42): loaded only when a panel field needs
# input.  Keep this separate from m5-config's normal menus: hush retains
# parsed function bodies in the NOMMU pool.

# --- on-screen keyboard -------------------------------------------------
# Three layers of tappable keys inside the 80x22 panel geometry.  A physical
# keyboard stays supported: its K events use the same field below.
KB_TOP=2
_KB0_0="q w e r t y u i o p"
_KB0_1="a s d f g h j k l"
_KB0_2="[ABC] z x c v b n m"
_KB0_4="[123] [spc] [del]"
_KB1_0="Q W E R T Y U I O P"
_KB1_1="A S D F G H J K L"
_KB1_2="[abc] Z X C V B N M"
_KB1_4="[123] [spc] [del]"
_KB2_0="1 2 3 4 5 6 7 8 9 0"
_KB2_1="! \" # $ % & ' ( ) * +"
_KB2_2=", - . / : ; < = > ? @"
_KB2_3="[ \\ ] ^ _ \` { | } ~"
_KB2_4="[abc] [spc] [del]"

_kbroww() {
	_kwt=${_kbs%% *}
	case "$_kbs" in
		*' '*) _kbs=${_kbs#* } ;;
		*) _kbs="" ;;
	esac
}

_kblock() {
	_kdw=$3
	[ "$_kdw" -gt 7 ] && _kdw=$((_kdw - 1))
	_kdl=${#4}; [ "$_kdl" -gt "$((_kdw - 2))" ] && _kdl=$((_kdw - 2))
	_kdp=$(( (_kdw - _kdl) / 2 )); _kdr=$((_kdw - _kdp - _kdl))
	printf "\033[%s;%sH${_BTN}%-${_kdw}s\033[0m" \
		"$(($1 + 1))" "$(($2 + 1))" ""
	printf "\033[%s;%sH${_BTN}%${_kdp}s%-${_kdl}.${_kdl}s%${_kdr}s\033[0m" \
		"$(($1 + 2))" "$(($2 + 1))" "" "$4" ""
	printf "\033[%s;%sH${_BTN}%-${_kdw}s\033[0m" \
		"$(($1 + 3))" "$(($2 + 1))" ""
}

_kb_keys() {
	case "$_kbl" in
		0) _krows="0 1 2 4"; _kbly=abc ;;
		1) _krows="0 1 2 4"; _kbly=ABC ;;
		*) _krows="0 1 2 3 4"; _kbly="123+sym" ;;
	esac
	printf '\033[%s;1H\033[J' "$((KB_TOP + 1))"
	for _ri in $_krows; do
		eval "_kbs=\$_KB${_kbl}_${_ri}"
		_n=0; _s=$_kbs
		while [ -n "$_s" ]; do
			_n=$((_n + 1))
			case "$_s" in
				*' '*) _s=${_s#* } ;;
				*) _s="" ;;
			esac
		done
		_kkw=$((80 / _n)); _off=$(( (80 - _n * _kkw) / 2 ))
		_top=$((KB_TOP + _ri * 3)); _col=$_off
		while [ -n "$_kbs" ]; do
			_kbroww
			_kblock "$_top" "$_col" "$_kkw" "$_kwt"
			_col=$((_col + _kkw))
		done
	done
	_tblock "$NAVTOP" 0 "[ cancel ]"
	_tblock "$NAVTOP" 40 "[ OK ]"
	msg "  layer $_kbly -- tap keys or type, [OK] saves"
}

_kb_field() {
	if [ "$_sec" = 1 ]; then
		_s=""
		while [ ${#_s} -lt ${#_buf} ]; do _s="$_s*"; done
		printf '\033[2;1H\033[0m> %s (%s)\033[K' "$_s" "${#_buf}"
	else
		_d=$_buf
		while [ ${#_d} -gt 76 ]; do _d=${_d#?}; done
		printf '\033[2;1H\033[0m> %.76s_\033[K' "$_d"
	fi
}

_kb_char() {
	if [ -n "$_max" ] && [ "${#_buf}" -ge "$_max" ]; then
		msg "  limit: $_max chars"
		return
	fi
	_buf="$_buf$1"
	_kb_field
}

_kb_hit() {
	for _ri in $_krows; do
		_t=$((KB_TOP + _ri * 3))
		[ "$1" -ge "$_t" ] && [ "$1" -lt $((_t + 3)) ] || continue
		eval "_kbs=\$_KB${_kbl}_${_ri}"
		_n=0; _s=$_kbs
		while [ -n "$_s" ]; do
			_n=$((_n + 1))
			case "$_s" in
				*' '*) _s=${_s#* } ;;
				*) _s="" ;;
			esac
		done
		_kkw=$((80 / _n)); _off=$(( (80 - _n * _kkw) / 2 ))
		[ "$2" -lt "$_off" ] && return 1
		_kj=$((($2 - _off) / _kkw))
		[ "$_kj" -ge "$_n" ] && return 1
		_kri=$_ri; _kcol=$((_off + _kj * _kkw)); _ktop=$_t
		return 0
	done
	return 1
}

_kb_press() {
	eval "_kbs=\$_KB${_kbl}_$1"
	_j=0
	while [ -n "$_kbs" ]; do
		_kbroww
		[ "$_j" = "$2" ] && break
		_j=$((_j + 1))
	done
	[ -n "$_kwt" ] || return 0
	_s=$_BTN; _BTN=$_TAP
	_kblock "$3" "$4" "$5" "$_kwt"
	_BTN=$_s
	_flash
	case "$_kwt" in
		"[ABC]") _kbl=1; _kb_keys ;;
		"[abc]") _kbl=0; _kb_keys ;;
		"[123]") _kbl=2; _kb_keys ;;
		"[del]")
			_kblock "$3" "$4" "$5" "$_kwt"
			[ -n "$_buf" ] && { _buf=${_buf%?}; _kb_field; } ;;
		"[spc]") _kblock "$3" "$4" "$5" "$_kwt"; _kb_char " " ;;
		*)
			_kblock "$3" "$4" "$5" "$_kwt"
			_kb_char "$_kwt"
			[ "$_kbl" = 1 ] && { _kbl=0; _kb_keys; } ;;
	esac
}

# --- physical keyboard --------------------------------------------------
# The Tab5 keyboard driver exposes a present attribute; BLE keyboards are
# present only while connected.  This is deliberately builtin-only.
INPUT_SYS="${M5CFG_INPUT_SYS:-/sys/class/input}"
_kbd_present() {
	for _kd in "$INPUT_SYS"/input*; do
		_kc=""
		read -r _kc 2>/dev/null < "$_kd/capabilities/key" || continue
		case "${_kc##* }" in
			*[37bfBF][fF][fF]????) ;;
			*) continue ;;
		esac
		_kn=""
		read -r _kn 2>/dev/null < "$_kd/name" || :
		if [ "$_kn" = tab5-keyboard ] || [ -e "$_kd/device/present" ]; then
			_kp=""
			read -r _kp 2>/dev/null < "$_kd/device/present" || continue
			[ "$_kp" = 1 ] || continue
		fi
		return 0
	done
	return 1
}

KBH_TOP=8
_kb_nokeys() {
	printf '\033[%s;1H\033[J' "$((KB_TOP + 1))"
	_tblock "$KBH_TOP" 0 "[ on-screen keys ]"
	_tblock "$NAVTOP" 0 "[ cancel ]"
	_tblock "$NAVTOP" 40 "[ OK ]"
	_msgrow=0
	msg "  keyboard connected -- type, Enter or [OK] saves"
}

_kb_draw() {
	if [ "$_kbh" = 1 ]; then _kb_nokeys; else _kb_keys; fi
}

# _ttext_run TITLE [SECRET [MAX [INIT]]]: touch text entry with a graphical or
# physical keyboard.  The caller has already selected the touch path.
_ttext_run() {
	_sec=${2:-0}; _max=${3:-}; _buf=${4:-}
	REPLY=""; _r=0; _kbl=0; _kbh=0; _kbm=0
	_kbd_present && _kbh=1
	if [ "$_sec" = 1 ]; then
		_echo_off
		trap '_echo_on; exit 130' HUP INT TERM
	fi
	scr_clear
	say "== $1 =="
	_kb_field
	_kb_draw
	while :; do
		_tget; _tg=$?
		[ "$_tg" = 1 ] && { _r=1; break; }
		[ "$_tg" = 2 ] && { _busy; _spin; continue; }
		: > "$EVF" 2>/dev/null || :
		case "$_ev" in
			T\ *) ;;
			K\ *)
				_c=${_ev#K }
				case "$_c" in
					enter) REPLY=$_buf; break ;;
					bs) [ -n "$_buf" ] && { _buf=${_buf%?}; _kb_field; } ;;
					?) _kb_char "$_c" ;;
				esac
				[ "$_kbh" = 0 ] && [ "$_kbm" = 0 ] && _kbd_present &&
					{ _kbh=1; _kb_nokeys; }
				continue ;;
			*) scr_clear; say "== $1 =="; _kb_field; _kb_draw; continue ;;
		esac
		_tr=${_ev#T }; _tc=${_tr#* }; _tr=${_tr%% *}
		if [ "$_tr" -ge "$NAVTOP" ]; then
			[ "$_tc" -ge 40 ] && REPLY=$_buf
			break
		fi
		if [ "$_kbh" = 1 ]; then
			if [ "$_tr" -ge "$KBH_TOP" ] && [ "$_tr" -lt $((KBH_TOP + 3)) ] &&
				[ "$_tc" -lt 40 ]; then
				_kbm=1
			elif _kbd_present; then
				continue
			fi
			_kbh=0; _kb_keys
			continue
		fi
		_kb_hit "$_tr" "$_tc" &&
			_kb_press "$_kri" "$_kj" "$_ktop" "$_kcol" "$_kkw"
	done
	if [ "$_sec" = 1 ]; then
		_echo_on
		trap '_cleanup; exit 130' HUP INT TERM
	fi
	return $_r
}
