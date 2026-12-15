#!/bin/bash
# Copy the Sonic Pi tutorial (Markdown chapters and images) into media/tutorial.
# Fails fast when SONIC_PI_PATH does not point at a Sonic Pi checkout, so a
# wrong path never reports success over the committed copy.
set -euo pipefail

usage() {
  echo "Usage: SONIC_PI_PATH=/path/to/sonic-pi bash scripts/copy-tutorial.sh [-h|--help]"
}

case "${1:-}" in
  -h | --help)
    usage
    exit 0
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SONIC_PI_ROOT="${SONIC_PI_PATH:-$SCRIPT_DIR/../../sonic-pi}"
SRC="$SONIC_PI_ROOT/etc/doc/tutorial"
IMAGES_SRC="$SONIC_PI_ROOT/etc/doc/images/tutorial"
DEST="$SCRIPT_DIR/../media/tutorial"

if [ ! -d "$SRC" ] || ! compgen -G "$SRC/*.md" >/dev/null; then
  echo "error: no tutorial chapters (*.md) in $SRC — set SONIC_PI_PATH to a Sonic Pi checkout (SONIC_PI_PATH=${SONIC_PI_PATH:-<unset>})" >&2
  usage >&2
  exit 1
fi

mkdir -p "$DEST/images"
cp "$SRC/"*.md "$DEST/"

if [ -d "$IMAGES_SRC" ]; then
  cp -r "$IMAGES_SRC/." "$DEST/images/"
else
  echo "warning: no tutorial images at $IMAGES_SRC — copied the text only" >&2
fi

echo "Copied tutorial content to $DEST"
echo "Chapters: $(find "$DEST" -maxdepth 1 -name '*.md' | wc -l | tr -d ' ')"
echo "Images: $(find "$DEST/images" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"
