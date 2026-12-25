import AppKit
import CoreGraphics

// A non-activating, click-through border. Never read titles or capture pixels.
// Core Graphics reports points measured downwards from the main display.
final class Strip: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
}

let args = CommandLine.arguments
guard args.count == 3, ["screen", "window"].contains(args[1]),
      (UInt32(args[2]) ?? 0) > 0 else { exit(2) }
let id = UInt32(args[2])!
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let isWindow = args[1] == "window"
var owner: Int?
var last: CGRect?
let strips = (0..<8).map { _ -> Strip in
    let panel = Strip(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                      backing: .buffered, defer: false)
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.ignoresMouseEvents = true
    panel.isOpaque = true
    panel.level = .screenSaver
    // The macOS compositor can omit a protected panel from a mirrored
    // presenter desktop. Only the local indicator is shareable here.
    // The v3 preload requires outgoing corner filtering before we start.
    panel.sharingType = .readOnly
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.backgroundColor = NSColor(srgbRed: 19/255, green: 206/255, blue: 121/255, alpha: 1)
    return panel
}

@MainActor enum Outline {
    static func target() -> CGRect? {
        if !isWindow {
            return NSScreen.screens.first {
                ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
            }?.frame
        }
        guard let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]],
              let item = list.first, item[kCGWindowNumber as String] as? UInt32 == id,
              let pid = item[kCGWindowOwnerPID as String] as? Int, owner == nil || owner == pid
        else { return nil }
        owner = pid
        guard item[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = item[kCGWindowBounds as String] as? [String: Any],
              let b = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              let primary = NSScreen.screens.first, b.width > 20, b.height > 20 else { return nil }
        return CGRect(x: b.minX, y: primary.frame.maxY - b.maxY, width: b.width, height: b.height)
    }

    static func refresh() {
        guard let rect = target() else {
            if last != nil { strips.forEach { $0.orderOut(nil) }; last = nil }
            return
        }
        if last == rect { return }
        last = rect
        let short = min(rect.width, rect.height)
        let d: CGFloat = isWindow ? 3 : min(3, max(1, floor(short * 0.006)))
        let arm: CGFloat = isWindow ? min(28, floor(short / 3)) : min(28, max(4, floor(short * 0.05)))
        var box = rect
        // Put the marks outside a window wherever there is room. Never
        // move a flush edge to the adjacent monitor or outside the desktop.
        if isWindow, let display = NSScreen.screens.first(where: { $0.frame.contains(rect) }) {
            box = rect.insetBy(dx: -d, dy: -d).intersection(display.frame)
        }
        var parts: [CGRect] = []
        for right in [false, true] {
            for top in [false, true] {
                parts.append(CGRect(x: right ? box.maxX-arm : box.minX, y: top ? box.maxY-d : box.minY,
                                    width: arm, height: d))
                parts.append(CGRect(x: right ? box.maxX-d : box.minX, y: top ? box.maxY-arm : box.minY+d,
                                    width: d, height: arm-d))
            }
        }
        for (panel, frame) in zip(strips, parts) {
            panel.setFrame(frame, display: true)
            if !panel.isVisible { panel.orderFrontRegardless() }
        }
    }

}

// The desktop holds this pipe only for the local publication's lifetime.
// EOF also removes all corner panels if the parent crashes.
FileHandle.standardInput.readabilityHandler = { handle in
    let data = handle.availableData
    if data.isEmpty { handle.readabilityHandler = nil; DispatchQueue.main.async { app.terminate(nil) } }
}
NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                       object: nil, queue: .main) { _ in DispatchQueue.main.async { last = nil; Outline.refresh() } }
if isWindow {
    // No Accessibility permission needed. Query only the chosen window.
    Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { _ in DispatchQueue.main.async { Outline.refresh() } }
}
DispatchQueue.main.async { Outline.refresh() }
app.run()
