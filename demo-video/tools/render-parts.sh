#!/bin/sh
# render-parts.sh [PART_SECONDS] -- the full film, rendered in parts.
#
# A full render takes more than an hour on a slow GPU.  This renders it ten
# seconds at a time into out/parts/, so that a run that was interrupted picks
# up at the first part it has not finished; then it joins the parts into
# out/tab5-demo.mp4 and adds the sound track as out/tab5-demo-sound.mp4.
#
# Do not edit src/ or data/ between two runs of one film: every part loads them
# again.  Remove out/parts/ to start over.
set -e
cd "$(dirname "$0")/.."
part="${1:-10}"
ffmpeg="${FFMPEG:-ffmpeg}"
dur=$(node tools/check-scenario.mjs | awk 'NR == 1 { print $2 }')
mkdir -p out/parts
list=out/parts/list.txt
: > "$list"
n=0
t=0
while [ "$(awk -v a="$t" -v d="$dur" 'BEGIN { print (a < d) ? 1 : 0 }')" = 1 ]; do
  to=$(awk -v a="$t" -v p="$part" -v d="$dur" 'BEGIN { b = a + p; print (b < d) ? b : d }')
  f=$(printf 'out/parts/part-%02d.mp4' "$n")
  if [ ! -f "$f.done" ]; then
    echo "== part $n: $t .. $to s  $(date +%H:%M:%S)"
    # RENDER_ARGS: more options for render.mjs, such as "--angle vulkan"
    # shellcheck disable=SC2086
    if ! node tools/render.mjs --from "$t" --to "$to" --out "$f" $RENDER_ARGS > "$f.log" 2>&1; then
      tail -8 "$f.log"
      exit 1
    fi
    touch "$f.done"
  fi
  echo "file '$(basename "$f")'" >> "$list"
  n=$((n + 1))
  t=$to
done
"$ffmpeg" -y -loglevel error -f concat -safe 0 -i "$list" -c copy -movflags +faststart out/tab5-demo.mp4
node tools/mkaudio.mjs out/tab5-demo.wav
"$ffmpeg" -y -loglevel error -i out/tab5-demo.mp4 -i out/tab5-demo.wav -map 0:v -map 1:a \
  -c:v copy -c:a aac -b:a 160k -shortest -movflags +faststart out/tab5-demo-sound.mp4
echo "== done $(date +%H:%M:%S)"
ls -l out/tab5-demo.mp4 out/tab5-demo-sound.mp4
