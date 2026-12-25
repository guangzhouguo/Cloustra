import CoreGraphics

// A modifier has flagsChanged events, not ordinary character key presses.
// Clearing both flags produces no Shift transition on an already awake screen.
func loginWakeEvents(source: CGEventSource) -> [CGEvent]? {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: 56, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: 56, keyDown: false) else { return nil }
    down.flags = .maskShift
    up.flags = []
    return [down, up]
}

func loginTabEvents(source: CGEventSource) -> [CGEvent]? {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: 48, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: 48, keyDown: false) else { return nil }
    down.flags = []
    up.flags = []
    return [down, up]
}
