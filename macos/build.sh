#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BASE="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL_HOME="$HOME/.local/share/vinyl-amp"
if [ "$BASE" != "$INSTALL_HOME" ]; then
  mkdir -p "$INSTALL_HOME"
  rsync -a --exclude='.git' --exclude='settings.json' --exclude='state.json' --exclude='backup' "$BASE/" "$INSTALL_HOME/"
fi
APP_NAME="黑胶功放 HiFi.app"
APP_DIR="/Applications/$APP_NAME"
CONTENTS="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RES_DIR="$CONTENTS/Resources"

echo "▶ 正在生成复古黑胶功放原生图标..."
ICONSET="/tmp/vinylamp.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"

swift - <<'SWIFT'
import Cocoa

func drawIcon(size: CGFloat) -> NSImage {
    let img = NSImage(size: NSSize(width: size, height: size))
    img.lockFocus()
    let rect = NSRect(x: 0, y: 0, width: size, height: size)

    // 圆角胡桃木底框
    let corner = size * 0.22
    let woodPath = NSBezierPath(roundedRect: rect.insetBy(dx: size * 0.03, dy: size * 0.03), xRadius: corner, yRadius: corner)
    let woodGrad = NSGradient(colors: [
        NSColor(calibratedRed: 0.44, green: 0.25, blue: 0.13, alpha: 1),
        NSColor(calibratedRed: 0.22, green: 0.12, blue: 0.06, alpha: 1)
    ])!
    woodGrad.draw(in: woodPath, angle: -90)

    // 内部拉丝黑金属面板
    let inner = rect.insetBy(dx: size * 0.10, dy: size * 0.10)
    let metalPath = NSBezierPath(roundedRect: inner, xRadius: corner * 0.72, yRadius: corner * 0.72)
    let metalGrad = NSGradient(colors: [
        NSColor(calibratedRed: 0.17, green: 0.18, blue: 0.20, alpha: 1),
        NSColor(calibratedRed: 0.08, green: 0.09, blue: 0.10, alpha: 1)
    ])!
    metalGrad.draw(in: metalPath, angle: -90)

    // 黑胶唱片
    let discRect = rect.insetBy(dx: size * 0.18, dy: size * 0.18)
    let discPath = NSBezierPath(ovalIn: discRect)
    NSColor(calibratedRed: 0.05, green: 0.05, blue: 0.06, alpha: 1).setFill()
    discPath.fill()

    // 细腻唱片纹路
    NSColor(calibratedWhite: 1.0, alpha: 0.09).setStroke()
    for i in 1...6 {
        let inset = size * (0.18 + CGFloat(i) * 0.032)
        let groove = NSBezierPath(ovalIn: rect.insetBy(dx: inset, dy: inset))
        groove.lineWidth = max(1.0, size * 0.004)
        groove.stroke()
    }

    // 中央暖金唱片标签
    let labelRect = rect.insetBy(dx: size * 0.37, dy: size * 0.37)
    let labelPath = NSBezierPath(ovalIn: labelRect)
    let amberGrad = NSGradient(colors: [
        NSColor(calibratedRed: 0.99, green: 0.81, blue: 0.45, alpha: 1),
        NSColor(calibratedRed: 0.76, green: 0.47, blue: 0.15, alpha: 1)
    ])!
    amberGrad.draw(in: labelPath, angle: -45)

    // 中心金属轴孔
    let holeRect = rect.insetBy(dx: size * 0.465, dy: size * 0.465)
    NSColor(calibratedRed: 0.10, green: 0.10, blue: 0.12, alpha: 1).setFill()
    NSBezierPath(ovalIn: holeRect).fill()

    // 复古金属唱臂
    let arm = NSBezierPath()
    arm.move(to: NSPoint(x: size * 0.79, y: size * 0.78))
    arm.line(to: NSPoint(x: size * 0.67, y: size * 0.38))
    NSColor(calibratedRed: 0.82, green: 0.84, blue: 0.88, alpha: 0.95).setStroke()
    arm.lineWidth = max(2.0, size * 0.024)
    arm.lineCapStyle = .round
    arm.stroke()

    let pivot = NSRect(x: size * 0.74, y: size * 0.73, width: size * 0.10, height: size * 0.10)
    NSColor(calibratedRed: 0.68, green: 0.70, blue: 0.75, alpha: 1).setFill()
    NSBezierPath(ovalIn: pivot).fill()

    img.unlockFocus()
    return img
}

let sizes: [(String, Int)] = [
    ("icon_16x16.png", 16), ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32), ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128), ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256), ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512), ("icon_512x512@2x.png", 1024),
]

for (name, px) in sizes {
    let img = drawIcon(size: CGFloat(px))
    if let tiff = img.tiffRepresentation,
       let rep = NSBitmapImageRep(data: tiff),
       let png = rep.representation(using: .png, properties: [:]) {
        try! png.write(to: URL(fileURLWithPath: "/tmp/vinylamp.iconset/\(name)"))
    }
}
SWIFT

echo "▶ 正在编译 Mac 原生 arm64 应用外壳..."
rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$RES_DIR"
iconutil -c icns "$ICONSET" -o "$RES_DIR/AppIcon.icns"
rm -rf "$ICONSET"

swiftc \
  -O \
  -target arm64-apple-macos13.0 \
  "$BASE/macos/main.swift" \
  -framework Cocoa \
  -framework WebKit \
  -framework MediaPlayer \
  -o "$MACOS_DIR/VinylAmp"

cat > "$CONTENTS/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>黑胶功放 HiFi</string>
  <key>CFBundleDisplayName</key>
  <string>黑胶功放 HiFi</string>
  <key>CFBundleIdentifier</key>
  <string>io.github.vinylamp.app</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>VinylAmp</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
xattr -dr com.apple.quarantine "$APP_DIR" 2>/dev/null || true

echo "✅ 编译打包成功：$APP_DIR"
du -sh "$APP_DIR"
