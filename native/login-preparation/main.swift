import AppKit
import ApplicationServices
import IOKit
import IOKit.pwr_mgt

// No password input, Keychain access, arbitrary key codes, or coordinates.
struct PreparationReport: Codable { let accessibility: Bool; let phase: String }
struct PreparationFailure: Error {}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
func access() -> Bool { AXIsProcessTrusted() && CGPreflightPostEventAccess() }
func state() -> String {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { if root != 0 { IOObjectRelease(root) } }
    let users = root == 0 ? nil : IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? [[String: Any]]
    return hostScreenState(session: CGSessionCopyCurrentDictionary() as? [String: Any], consoleUsers: users, uid: getuid(), frontmost: NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
}
func login() -> NSRunningApplication? {
    let matches = NSWorkspace.shared.runningApplications.filter {
        $0.bundleIdentifier == "com.apple.loginwindow" && $0.bundleURL?.path == "/System/Library/CoreServices/loginwindow.app" && !$0.isTerminated
    }
    return matches.count == 1 ? matches[0] : nil
}
func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    AXUIElementSetMessagingTimeout(e, 0.1)
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}
func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}
func secure(_ e: AXUIElement, _ pid: pid_t) -> Bool {
    var owner: pid_t = 0
    return AXUIElementGetPid(e, &owner) == .success && owner == pid && attribute(e, kAXRoleAttribute) as? String == kAXTextFieldRole && attribute(e, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
}
func readFocus(_ node: AXUIElement) -> LoginFocusRead<AXUIElement> {
    AXUIElementSetMessagingTimeout(node, 0.1)
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(node, kAXFocusedUIElementAttribute as CFString, &value)
    if result == .noValue { return .known(nil) }
    guard result == .success else { return .failed }
    guard let value = value else { return .known(nil) }
    guard let focus = element(value) else { return .failed }
    return .known(focus)
}
func focused(_ pid: pid_t, field: AXUIElement) -> Bool {
    guard case .known(let appFocus) = readFocus(AXUIElementCreateApplication(pid)),
          case .known(let systemFocus) = readFocus(AXUIElementCreateSystemWide()),
          let target = hostScreenFocusedTarget(application: appFocus, system: systemFocus, isSecure: { secure($0, pid) }, same: { CFEqual($0, $1) }) else { return false }
    return CFEqual(target, field)
}
func visible(_ e: AXUIElement) -> Bool {
    guard attribute(e, "AXHidden") as? Bool != true,
          let position = attribute(e, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let size = attribute(e, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return false }
    var point = CGPoint.zero, extent = CGSize.zero
    guard AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &point),
          AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &extent),
          point.x.isFinite, point.y.isFinite, extent.width.isFinite, extent.height.isFinite,
          extent.width > 0, extent.height > 0 else { return false }
    var displays = [CGDirectDisplayID](repeating: 0, count: 16), count: UInt32 = 0
    guard CGGetActiveDisplayList(16, &displays, &count) == .success else { return false }
    let frame = CGRect(origin: point, size: extent)
    return displays.prefix(Int(count)).contains { CGDisplayBounds($0).intersects(frame) }
}
func candidate(_ pid: pid_t, deadline: Date) -> LoginCandidateSelection<AXUIElement> {
    var pending: [(AXUIElement, Int)] = [(AXUIElementCreateApplication(pid), 0)]
    var visited: [AXUIElement] = [], fields: [AXUIElement] = [], candidates: [LoginCandidate] = []
    while let (node, depth) = pending.popLast() {
        guard Date() < deadline, visited.count < 128 else { return .unsafe }
        if visited.contains(where: { CFEqual($0, node) }) { continue }
        visited.append(node)
        var owner: pid_t = 0
        guard AXUIElementGetPid(node, &owner) == .success, owner == pid else { return .unsafe }
        if attribute(node, "AXHidden") as? Bool == true || attribute(node, kAXMinimizedAttribute) as? Bool == true { continue }
        if secure(node, pid) {
            let index = fields.count
            fields.append(node)
            candidates.append(LoginCandidate(index: index, pid: owner, secure: true, enabled: attribute(node, kAXEnabledAttribute) as? Bool == true, visible: visible(node)))
        }
        var childCount: CFIndex = 0
        let result = AXUIElementGetAttributeValueCount(node, kAXChildrenAttribute as CFString, &childCount)
        if result == .attributeUnsupported || result == .noValue { continue }
        guard result == .success, childCount >= 0, childCount <= 128 - visited.count - pending.count else { return .unsafe }
        if childCount == 0 { continue }
        guard depth < 8 else { return .unsafe }
        var children: CFArray?
        guard AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, childCount, &children) == .success, let values = children as? [AnyObject] else { return .unsafe }
        for value in values {
            guard let child = element(value) else { return .unsafe }
            pending.append((child, depth + 1))
        }
    }
    switch selectLoginCandidate(candidates, expectedPID: pid, complete: true) {
    case .selected(let index): return .selected(fields[index])
    case .none: return .none
    case .unsafe: return .unsafe
    }
}
func mayAct(_ pid: pid_t) -> Bool {
    guard loginPreparationMayAct(state: state(), accessibility: access(), processVerified: login()?.processIdentifier == pid) else { return false }
    let appFocus = readFocus(AXUIElementCreateApplication(pid))
    let systemFocus = readFocus(AXUIElementCreateSystemWide())
    return loginPreparationFocusReadsAllowRecovery(application: appFocus, system: systemFocus, belongsToLogin: { item in
        var owner: pid_t = 0
        return AXUIElementGetPid(item, &owner) == .success && owner == pid
    }, isSecure: { secure($0, pid) }, same: { CFEqual($0, $1) })
}
func waitForLoginPresentation() { RunLoop.current.run(until: Date().addingTimeInterval(0.15)) }
func prepare() -> PreparationReport {
    guard access() else { return PreparationReport(accessibility: false, phase: "permission-required") }
    if state() == "unlocked" { return PreparationReport(accessibility: true, phase: "unlocked") }
    guard let pid = login()?.processIdentifier, mayAct(pid) else { return PreparationReport(accessibility: true, phase: "unavailable") }
    var assertion: IOPMAssertionID = 0
    IOPMAssertionDeclareUserActivity("Butler login preparation" as CFString, kIOPMUserActiveLocal, &assertion)
    defer { if assertion != 0 { IOPMAssertionRelease(assertion) } }
    let deadline = Date().addingTimeInterval(2)
    guard let source = CGEventSource(stateID: .hidSystemState), let shift = loginWakeEvents(source: source), mayAct(pid) else { return PreparationReport(accessibility: access(), phase: "unavailable") }
    for event in shift { event.post(tap: .cghidEventTap) }
    for attempt in 0..<6 {
        waitForLoginPresentation()
        if state() == "unlocked" { return PreparationReport(accessibility: access(), phase: "unlocked") }
        guard Date() < deadline, mayAct(pid) else { return PreparationReport(accessibility: access(), phase: "unavailable") }
        let selection = candidate(pid, deadline: deadline)
        if case .unsafe = selection { return PreparationReport(accessibility: access(), phase: "unavailable") }
        if case .selected(let field) = selection {
            if focused(pid, field: field) { return PreparationReport(accessibility: true, phase: "ready") }
            guard mayAct(pid), secure(field, pid), visible(field), attribute(field, kAXEnabledAttribute) as? Bool == true, Date() < deadline else { return PreparationReport(accessibility: access(), phase: "unavailable") }
            AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            if mayAct(pid), focused(pid, field: field) { return PreparationReport(accessibility: true, phase: "ready") }
        }
        if loginPreparationMayTab(selection: selection, attempt: attempt), Date() < deadline, mayAct(pid), let tab = loginTabEvents(source: source) {
            for event in tab { event.post(tap: .cghidEventTap) }
        }
    }
    return PreparationReport(accessibility: access(), phase: "no-secure-field")
}
do {
    guard CommandLine.arguments.count == 2 else { throw PreparationFailure() }
    let result: PreparationReport
    switch CommandLine.arguments[1] {
    case "status": result = PreparationReport(accessibility: access(), phase: access() ? "available" : "permission-required")
    case "prepare": result = prepare()
    case "permissions":
        guard state() == "unlocked" else { throw PreparationFailure() }
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
        result = PreparationReport(accessibility: access(), phase: access() ? "available" : "permission-required")
    default: throw PreparationFailure()
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(result))
} catch { exit(1) }
