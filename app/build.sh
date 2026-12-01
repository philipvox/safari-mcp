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
# The app and its Safari extension share a folder through this app group. It must start with the team ID.
TEAM_ID="${TEAM_ID:-DX7MCA54J8}"
APPGROUP="$TEAM_ID.com.philipglenn.safarisidekick"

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
sed -e "s/__VERSION__/$VERSION/g" -e "s/__APPGROUP__/$APPGROUP/g" app/extension/Info.plist > "$EXT/Contents/Info.plist"
cp -R app/extension/web/ "$EXT/Contents/Resources/"
# The panel is the chat page, with a transport that goes through the extension.
sed 's#<script src="ui.js"></script>#<script src="transport.js"></script>\
<script src="ui.js"></script>#' src/chat.html > "$EXT/Contents/Resources/sidebar.html"
cp src/chat-ui.js "$EXT/Contents/Resources/ui.js"
sed -i '' "s/__VERSION__/$VERSION/g" "$EXT/Contents/Resources/manifest.json"

cp "$NODE" "$APP/Contents/Helpers/node"
# Node's licence must travel with it. Official builds keep it next to bin/.
NODE_LICENSE="$(dirname "$(dirname "$NODE")")/LICENSE"
[ -f "$NODE_LICENSE" ] || { echo "Node's LICENSE was not found next to $NODE. Use an official Node build." >&2; exit 1; }
cp "$NODE_LICENSE" "$APP/Contents/Resources/node-LICENSE"
chmod 755 "$APP/Contents/Helpers/node"
cp -R bin src package.json LICENSE THIRD_PARTY_NOTICES.md "$APP/Contents/Resources/engine/"
sed -e "s/__VERSION__/$VERSION/g" -e "s/__APPGROUP__/$APPGROUP/g" app/Info.plist > "$APP/Contents/Info.plist"
sed "s/__APPGROUP__/$APPGROUP/g" app/app.entitlements > build/app.entitlements
sed "s/__APPGROUP__/$APPGROUP/g" app/extension/extension.entitlements > build/extension.entitlements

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
codesign "${OPTS[@]}" --entitlements build/extension.entitlements -s "$SIGN" "$EXT"
codesign "${OPTS[@]}" --entitlements app/node.entitlements -s "$SIGN" "$APP/Contents/Helpers/node"
codesign "${OPTS[@]}" --entitlements build/app.entitlements -s "$SIGN" "$APP"
codesign --verify --deep --strict "$APP"
# Safari uses whichever copy of the extension macOS registered last. Keep it on the installed app,
# so a local build (often unsigned) never replaces the working toolbar button.
INSTALLED="/Applications/$NAME.app"
if [ -d "$INSTALLED" ]; then
  LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  pluginkit -r "$EXT" 2>/dev/null || true
  "$LSR" -u "$APP" 2>/dev/null || true
  pluginkit -a "$INSTALLED/Contents/PlugIns/SidekickExtension.appex" 2>/dev/null || true
fi
echo "Built $APP ($VERSION, $ARCH)"
