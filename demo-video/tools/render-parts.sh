#!/bin/sh
# render-parts.sh [PART_SECONDS] -- the full film, rendered in parts.
#
# A full render takes more than an hour on a slow GPU.  This renders it ten
# seconds at a time into out/parts/, so that a run that was interrupted picks
# up at the first part it has not finished; then it joins the parts into
# out/tab5-demo.mp4 and adds the sound track as out/tab5-demo-sound.mp4.
#
# JOBS=4 renders four parts at a time.  The software renderer draws on one
# core, so on a machine without a GPU give it the number of cores; on a GPU
# leave it at 1.
#
# Do not edit src/ or data/ between two runs of one film: every part loads them
# again.  Remove out/parts/ to start over.
set -e
cd "$(dirname "$0")/.."
part="${1:-10}"
jobs="${JOBS:-1}"
ffmpeg="${FFMPEG:-ffmpeg}"
dur=$(node tools/check-scenario.mjs | awk 'NR == 1 { print $2 }')
mkdir -p out/parts
list=out/parts/list.txt
todo=out/parts/todo.txt
: > "$list"
: > "$todo"
n=0
t=0
while [ "$(awk -v a="$t" -v d="$dur" 'BEGIN { print (a < d) ? 1 : 0 }')" = 1 ]; do
  to=$(awk -v a="$t" -v p="$part" -v d="$dur" 'BEGIN { b = a + p; print (b < d) ? b : d }')
  f=$(printf 'out/parts/part-%02d.mp4' "$n")
  [ -f "$f.done" ] || echo "$n $t $to $f" >> "$todo"
  echo "file '$(basename "$f")'" >> "$list"
  n=$((n + 1))
  t=$to
done
# RENDER_ARGS: more options for render.mjs, such as "--angle vulkan"
export RENDER_ARGS
# shellcheck disable=SC2016
xargs -r -P "$jobs" -L 1 sh -c '
  echo "== part $1: $2 .. $3 s  $(date +%H:%M:%S)"
  if ! node tools/render.mjs --from "$2" --to "$3" --out "$4" $RENDER_ARGS > "$4.log" 2>&1; then
    echo "== part $1 failed:"
    tail -8 "$4.log"
    exit 255
  fi
  touch "$4.done"
  echo "== part $1 done  $(date +%H:%M:%S)"
' sh < "$todo"
"$ffmpeg" -y -loglevel error -f concat -safe 0 -i "$list" -c copy -movflags +faststart out/tab5-demo.mp4
node tools/mkaudio.mjs out/tab5-demo.wav
"$ffmpeg" -y -loglevel error -i out/tab5-demo.mp4 -i out/tab5-demo.wav -map 0:v -map 1:a \
  -c:v copy -c:a aac -b:a 160k -movflags +faststart out/tab5-demo-sound.mp4
# MUSIC=file: a third film, out/tab5-demo-music.mp4, with that music under the
# key sounds: from its start, at MUSIC_DB (default -3 dB), faded out at the end.
if [ -n "$MUSIC" ]; then
  "$ffmpeg" -y -loglevel error -i out/tab5-demo.mp4 -i out/tab5-demo.wav -i "$MUSIC" -filter_complex \
    "[2:a]aresample=48000,atrim=0:$dur,volume=${MUSIC_DB:--3}dB,afade=t=in:d=0.4,afade=t=out:st=$(awk -v d="$dur" 'BEGIN { print d - 4.5 }'):d=4.5[m];[1:a][m]amix=inputs=2:normalize=0,alimiter=limit=0.89[a]" \
    -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -movflags +faststart out/tab5-demo-music.mp4
fi
echo "== done $(date +%H:%M:%S)"
ls -l out/tab5-demo*.mp4
