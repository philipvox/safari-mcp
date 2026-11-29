// Draws the app icon: a clay tile with a pale pointer. Usage: swift icon.swift out.png [toolbar]
// With "toolbar", the pointer is cut out of the tile instead, so the icon still reads if Safari
// draws it as a one-colour template.
import AppKit
let size = 1024.0
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 185, yRadius: 185)
NSColor(srgbRed: 0xc9 / 255, green: 0x64 / 255, blue: 0x42 / 255, alpha: 1).setFill()
tile.fill()
// A pointer arrow, tip at the upper left.
let p = NSBezierPath()
let pts: [(Double, Double)] = [(372, 742), (372, 318), (478, 412), (548, 262), (622, 296), (552, 444), (694, 452)]
p.move(to: NSPoint(x: pts[0].0, y: pts[0].1))
for q in pts.dropFirst() { p.line(to: NSPoint(x: q.0, y: q.1)) }
p.close()
p.lineJoinStyle = .round
p.lineWidth = 36
let pale = NSColor(srgbRed: 0xfa / 255, green: 0xf9 / 255, blue: 0xf5 / 255, alpha: 1)
if CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "toolbar" {
    NSGraphicsContext.current!.compositingOperation = .clear
    NSColor.black.setFill(); NSColor.black.setStroke()
} else {
    pale.setFill(); pale.setStroke()
}
p.fill(); p.stroke()
NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
