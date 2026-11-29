#!/bin/bash
# Builds build/Safari Sidekick.app from the engine in this repository.
#   NODE_BINARY=/path/to/node   an official Node build (18 or newer) to put inside the app; default: the node on PATH
#   SIGN_ID="Developer ID Application: ..."   sign for distribution; default: ad-hoc signature for local use
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="Safari Sidekick"
APP="build/$NAME.app"
NODE="${NODE_BINARY:-$(command -v node)}"
ARCH="$(lipo -archs "$NODE")"
VERSION="$("$NODE" -p "require('./package.json').version")"
SIGN="${SIGN_ID:--}"

rm -rf "$APP" build/icon.iconset
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Helpers" "$APP/Contents/Resources/engine"

# The app can only run on the architectures its Node has.
TARGETS=()
for a in $ARCH; do
  swiftc -O -target "$a-apple-macos13" -o "build/$NAME-$a" app/main.swift
  TARGETS+=("build/$NAME-$a")
done
lipo -create "${TARGETS[@]}" -output "$APP/Contents/MacOS/$NAME"
rm -f "${TARGETS[@]}"

# The Safari extension: a toolbar button that opens this app. It must be sandboxed.
EXT="$APP/Contents/PlugIns/SidekickExtension.appex"
mkdir -p "$EXT/Contents/MacOS" "$EXT/Contents/Resources"
TARGETS=()
for a in $ARCH; do
  swiftc -O -target "$a-apple-macos13" -parse-as-library -application-extension -module-name SidekickExtension \
    -Xlinker -e -Xlinker _NSExtensionMain -o "build/ext-$a" app/extension/Handler.swift
  TARGETS+=("build/ext-$a")
done
lipo -create "${TARGETS[@]}" -output "$EXT/Contents/MacOS/SidekickExtension"
rm -f "${TARGETS[@]}"
sed "s/__VERSION__/$VERSION/g" app/extension/Info.plist > "$EXT/Contents/Info.plist"
cp -R app/extension/web/ "$EXT/Contents/Resources/"
sed -i '' "s/__VERSION__/$VERSION/g" "$EXT/Contents/Resources/manifest.json"

cp "$NODE" "$APP/Contents/Helpers/node"
chmod 755 "$APP/Contents/Helpers/node"
cp -R bin src package.json LICENSE "$APP/Contents/Resources/engine/"
sed "s/__VERSION__/$VERSION/g" app/Info.plist > "$APP/Contents/Info.plist"

swift app/icon.swift build/icon-1024.png
mkdir build/icon.iconset
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon-1024.png --out "build/icon.iconset/icon_${s}x${s}.png" > /dev/null
  d=$((s * 2))
  sips -z $d $d build/icon-1024.png --out "build/icon.iconset/icon_${s}x${s}@2x.png" > /dev/null
done
iconutil -c icns build/icon.iconset -o "$APP/Contents/Resources/AppIcon.icns"
mkdir -p "$EXT/Contents/Resources/icons"
for s in 48 96 128 256 512; do sips -z $s $s build/icon-1024.png --out "$EXT/Contents/Resources/icons/icon-$s.png" > /dev/null; done
swift app/icon.swift build/toolbar-1024.png toolbar
for s in 16 19 32 38; do sips -z $s $s build/toolbar-1024.png --out "$EXT/Contents/Resources/icons/toolbar-$s.png" > /dev/null; done
rm -rf build/icon.iconset build/icon-1024.png build/toolbar-1024.png

OPTS=(--force --options runtime)
[ "$SIGN" != "-" ] && OPTS+=(--timestamp)
codesign "${OPTS[@]}" --entitlements app/extension/extension.entitlements -s "$SIGN" "$EXT"
codesign "${OPTS[@]}" --entitlements app/node.entitlements -s "$SIGN" "$APP/Contents/Helpers/node"
codesign "${OPTS[@]}" --entitlements app/app.entitlements -s "$SIGN" "$APP"
codesign --verify --deep --strict "$APP"
echo "Built $APP ($VERSION, $ARCH)"
