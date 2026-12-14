#!/usr/bin/env bash
# يبني فيديو العرض 1080×1920 من سكرين شوتس اللعبة (كل مشهد ~٣.٤ ثانية).
# الاستخدام: tools/make-video.sh [مجلد السكرين شوتس] [ملف الفيديو]
set -euo pipefail
cd "$(dirname "$0")/.."

SCREENS="${1:-artifacts/screens}"
OUTFILE="${2:-artifacts/khamen-elmatal-demo.mp4}"
DUR="${SCENE_SECONDS:-3.4}"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "محتاج ffmpeg" >&2
  exit 1
fi

LIST="$(mktemp)"
trap 'rm -f "$LIST"' EXIT

count=0
for f in "$SCREENS"/0*.png; do
  printf "file '%s'\nduration %s\n" "$(pwd)/$f" "$DUR" >> "$LIST"
  count=$((count + 1))
done

if [ "$count" -eq 0 ]; then
  echo "مفيش سكرين شوتس في $SCREENS" >&2
  exit 1
fi

# آخر فريم بيتكرر عشان مدة آخر مشهد تتحسب
last="$(ls "$SCREENS"/0*.png | tail -1)"
printf "file '%s'\nduration %s\n" "$(pwd)/$last" "$DUR" >> "$LIST"

total="$(awk -v c="$count" -v d="$DUR" 'BEGIN{printf "%.2f", c*d}')"
fade_out="$(awk -v t="$total" 'BEGIN{printf "%.2f", t-0.5}')"

ffmpeg -y -hide_banner -loglevel error -f concat -safe 0 -i "$LIST" \
  -vf "fps=30,scale=1080:1920:flags=lanczos,fade=t=in:st=0:d=0.5,fade=t=out:st=${fade_out}:d=0.5,format=yuv420p" \
  -t "$total" -c:v libx264 -profile:v high -crf 20 -movflags +faststart "$OUTFILE"

echo "تم: $OUTFILE (${total} ثانية، ${count} مشهد)"
