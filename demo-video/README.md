# Feature demo video

A two-minute film of the Tab5 running this Linux: it boots, runs `uname -a` and
`nproc`, edits a MicroPython program in `vi` and runs it, joins a Wi-Fi network
from the touch menu of `m5-config`, takes an SSH login, and goes through a Deep
Sleep with a timer wake.

Nothing is filmed.  The device is a 3D model (three.js) of the M5Stack Tab5 with
the Tab5 Keyboard (A164) on its dock, built from M5Stack's dimension drawings.
What its panel shows is console output replayed through an emulation of the
Linux virtual console and drawn with the kernel's own `TER16x32` font, 80 x 22
characters on 1280 x 720 pixels, in the `amber` text colour.

```
npm install
node tools/render.mjs --still 30.4,56            # single frames into out/
node tools/render.mjs --scale 0.5 --step 2 --spp 4 --out out/draft.mp4
node tools/render.mjs                             # out/tab5-demo.mp4, 1920x1080, 30 fps
node tools/render.mjs --sound                     # and out/tab5-demo-sound.mp4, with a sound track
sh tools/render-parts.sh                          # the same two files, in parts: can be interrupted
node tools/serve.mjs                              # http://127.0.0.1:8123/?play=1&spp=2
```

It needs Node 20 or later, Google Chrome (`CHROME=...` if it is not in the usual
place) and `ffmpeg` (`FFMPEG=...` if it is not on the path).  Every frame is
drawn by headless Chrome and piped to ffmpeg; the page is deterministic, so a
frame comes out the same every time.  The captions are set in Inter and Cascadia
Mono (both SIL OFL 1.1), which `npm install` brings, so the film does not depend
on the fonts of the machine.

The full film is 3628 frames, each the sum of 16 renders, and takes a long time:
`tools/render-parts.sh` renders it ten seconds at a time and, run again after an
interruption, goes on from the first part that is not finished.

| Where it is drawn | Option | Measured |
| :--- | :--- | :--- |
| Windows, on the GPU (Direct3D 11) | the default there | 1.1 s a frame on an Intel HD Graphics 4000 of 2012: about 65 min |
| Anywhere, without a GPU (SwiftShader) | the default on Linux and macOS | about 34 s a frame on the CPU of that same machine: 34 hours there. 9.5 s a frame on a cloud Xeon; it draws on one core, so four parts at a time (`JOBS=4`) on four cores make the film in about two and a half hours |
| Linux or macOS, on the GPU | `--angle vulkan`, `--angle metal` | not tried |

The software renderer gives the same picture as the GPU (PSNR 52 dB between the
two at the same frame), so the choice is only about time.  On a machine without
a GPU, `--spp 4` takes about a quarter of the time, with coarser soft shadows
and depth of field, and `--scale 0.5` makes a 960x540 film.  `render-parts.sh` passes such options on:

```
RENDER_ARGS="--angle vulkan" sh tools/render-parts.sh
RENDER_ARGS="--spp 4" CHROME=/opt/chrome/chrome sh tools/render-parts.sh
JOBS=4 sh tools/render-parts.sh                   # no GPU: one part on each core
```

On Linux Chrome is started with `--no-sandbox` (its sandbox does not start in
most containers, and the only page it opens is this one, from 127.0.0.1).

The film is silent.  `--sound` adds a second file with a synthesised track: a
click for every key press and a touch for every tap, made by `tools/mkaudio.mjs`
from the same timeline as the picture.  It is not a recording of the keyboard.

`MUSIC=track.mp3 sh tools/render-parts.sh` adds a third file, `out/tab5-demo-music.mp4`,
with that music under the key sounds (`MUSIC_DB=-3` sets its level); with the
parts already rendered this takes seconds.  The music is not in the repository.
The film was made with "Early Encounter" by HoliznaCC0 (*Retro Gamer Soundtrack
Vol. 2*, <https://holiznacc0.bandcamp.com/track/early-encounter>), an artist who
releases under CC0; check the licence on that page before publishing.

## Where the pictures come from

| On screen | Source |
| :--- | :--- |
| Kernel boot messages | `data/boot-tab5.log`: the serial capture of a real Tab5 boot (build B74), from `Booting Linux` to `Run /sbin/init`. The panel shows these lines the way fbcon does: the log so far in one go when the console starts, then line by line. |
| `uname -a`, `nproc`, `vi`, `python3` | `data/capture-shell.json`: typed key by key on a Stamp-P4 board, which runs the same root filesystem, with `tools/capture-serial.py`. Every byte after a key press is what the board sent. |
| `m5-config` | `data/capture-m5config.json`: the repository's `m5-config` itself, run in its panel (touch) mode by `tools/m5cfg-env.sh` and driven by `tools/capture-m5config.py` with the taps and keys of `data/events-m5config.json`. |
| SSH window | The login banner is `linux/m3-lab/rootfs-overlay-tab5/etc/motd`; the program's answer is the one from the recorded session. |

Staged, because no Tab5 was on the desk when the film was made (each place is
marked `STAGED` in `src/scenario.js`):

- `uname -a` shows the host name `tab5` and the build stamp from the Tab5 boot
  log instead of the Stamp-P4's.
- The boot log was captured with no keyboard on the dock; its `tab5-keyboard:
  absent` line is replaced by the `attached, fw 0x01, polling at 40 Hz` line the
  driver logs with the keyboard on (recorded in the v0.6.0 validation).
- The network in `m5-config` is an example (`home-wifi`, `192.168.1.23`), and
  the address is there as soon as the menu returns; a real board takes a few
  seconds to join and get its lease.
- The SSH session and the wake after `deepsleep 10` are composed from the
  formats the code prints and from the recorded run (`slept_ms=11236`,
  `wake_reason` = `timer`).
- Waits are shortened: the boot, the menu's pauses and the ten seconds of sleep
  are marked `time-lapse` in the picture.

To replace a staged part with the real thing, record it on a Tab5 with
`tools/capture-serial.py` and point `src/scenario.js` at the new file.

## Files

| File | What it does |
| :--- | :--- |
| `src/vt.js`, `src/screen.js` | The Linux VT (palette slots, `build_attr` rules, the escape sequences the sessions use) and the fbcon-style painter. |
| `src/keys.js`, `src/device.js` | The A164 key matrix with its legends, and the model of both units. |
| `src/studio.js` | Desk, lights, and the renderer: each frame is the average of `spp` jittered renders (anti-aliasing, depth of field, soft shadows, motion blur), then bloom and tone mapping. |
| `src/scenario.js` | The script of the film as a timeline: console bytes, key presses, taps, camera moves, captions. |
| `src/player.js`, `src/overlay.js`, `src/main.js` | Put the timeline on the model and the words on the picture. |
| `tools/render.mjs`, `tools/serve.mjs` | Render with headless Chrome; serve the page for a look in a browser. |
| `tools/render-parts.sh` | The full render in resumable parts, joined at the end. |
| `tools/mkaudio.mjs` | Synthesises the optional sound track from the timeline. |
| `tools/check-scenario.mjs`, `tools/cast-dump.mjs`, `tools/vt-shot.mjs` | Text and picture dumps of what the panel shows, without the 3D part. |
| `tools/mkfont.mjs` | Makes `data/ter16x32.js` from the kernel's `lib/fonts/font_ter16x32.c`. |
