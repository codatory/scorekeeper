#!/bin/sh
# Regenerates the PWA icons from primitives so the repo carries no binary source
# file to hand-edit. Re-run after changing the palette: sh web/scripts/make-icons.sh
set -eu
command -v magick >/dev/null 2>&1 || {
	echo "need ImageMagick 7 (magick) on PATH to draw the icons" >&2
	exit 1
}
cd "$(dirname "$0")/.."
out=public/icons
mkdir -p "$out"

felt_dark='#0F2118'
felt_light='#1F4230'
brass='#E0A83B'
ivory='#F7F3E9'
crimson='#B83227'

command -v fc-match >/dev/null 2>&1 || {
	echo "need fontconfig (fc-match) on PATH to locate a font with the spade glyph" >&2
	exit 1
}
font=$(fc-match -f '%{file}' 'DejaVu Sans' 2>/dev/null || true)
if [ ! -f "$font" ]; then
	echo "need a font with the spade glyph (DejaVu Sans) to draw the icons" >&2
	exit 1
fi

# $1 size, $2 output, $3 chip radius, $4 spade pointsize
chip() {
	size=$1; file=$2; r=$3; pt=$4
	magick -size "${size}x${size}" "radial-gradient:$felt_light-$felt_dark" \
		-fill "$brass" -draw "circle $((size/2)),$((size/2)) $((size/2)),$((size/2-r))" \
		-fill "$ivory" -draw "circle $((size/2)),$((size/2)) $((size/2)),$((size/2-r*16/20))" \
		-font "$font" -fill "$crimson" -pointsize "$pt" -gravity center -annotate +0+"$((pt/14))" '♠' \
		"$file"
}

chip 512 "$out/icon-512.png" 200 250
chip 192 "$out/icon-192.png" 76 94
chip 180 "$out/apple-touch-icon.png" 70 88
# Maskable icons get masked to a circle by the launcher, so the artwork has to
# stay inside the ~66% safe zone with the background bleeding to the edges.
chip 512 "$out/icon-maskable-512.png" 150 190

magick "$out/icon-192.png" -resize 32x32 "$out/favicon-32.png"
echo "wrote $(ls "$out")"
