import AppKit
import ApplicationServices
import IOKit
import IOKit.pwr_mgt
import Security
import OpenDirectory

// A one-shot helper: only stdout is a bounded status object. Credentials are
// accepted on stdin and never passed to a shell, clipboard or authentication DB.
struct Report: Codable {
    var state: String; var user: String?; var accessibility: Bool
    var canLock: Bool; var canUnlock: Bool; var detail: String; var quickUnlockConfigured: Bool
}
struct Failure: Error {}
// Resolve the system lock primitive at runtime. It is a private API and may
// disappear on a future OS; a permission-gated shortcut remains the fallback.
typealias LockFunction = @convention(c) () -> Void
let loginFramework = dlopen("/System/Library/PrivateFrameworks/login.framework/login", RTLD_LAZY | RTLD_LOCAL)
let lockFunction: LockFunction? = loginFramework.flatMap { handle in
    dlsym(handle, "SACLockScreenImmediate").map { unsafeBitCast($0, to: LockFunction.self) }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
// Background commands must fail closed instead of hanging on a Keychain prompt
// while the user is locked out. Never unlock a Keychain programmatically.
SecKeychainSetUserInteractionAllowed(false)
let credentials = HostScreenCredentialStore()
func session() -> [String: Any]? { CGSessionCopyCurrentDictionary() as? [String: Any] }
func screenState() -> String {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { if root != 0 { IOObjectRelease(root) } }
    let users = root == 0 ? nil : IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? [[String: Any]]
    return hostScreenState(session: session(), consoleUsers: users, uid: getuid(), frontmost: NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
}
func report() -> Report {
    let state = screenState(), access = AXIsProcessTrusted() && CGPreflightPostEventAccess()
    let valid = state == "locked" || state == "unlocked"
    let detail: String
    if !valid { detail = state == "no-user" ? "当前没有管家所属用户的活动桌面；首次登录及 FileVault 不能由此解锁。" : "无法确认系统锁屏状态，已停止控制。" }
    else if !access { detail = "远程解锁需要在 Mac 的系统设置 → 隐私与安全性 → 辅助功能中允许主机管家控制。" }
    else if state == "locked" { detail = (try? loginTarget()) != nil ? "主机已锁屏，可使用 Mac 登录密码解锁。" : "主机已锁屏。请先唤醒登录界面；尚未确认系统密码输入框。" }
    else { detail = "主机已解锁。" }
    return Report(state: state, user: valid ? NSUserName() : nil, accessibility: access,
                  canLock: state == "unlocked" && (access || lockFunction != nil), canUnlock: state == "locked" && access && (try? loginTarget()) != nil, detail: detail,
                  quickUnlockConfigured: credentials.configured())
}
func key(_ code: CGKeyCode, pid: pid_t? = nil, flags: CGEventFlags = [], text: [UniChar]? = nil) throws {
    guard let source = CGEventSource(stateID: .hidSystemState),
          let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else { throw Failure() }
    down.flags = flags; up.flags = flags
    if let text = text { text.withUnsafeBufferPointer { buffer in
        down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress!)
        up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress!)
    } }
    if let pid = pid { down.postToPid(pid); up.postToPid(pid) }
    else { down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap) }
}
func wake() {
    var assertion: IOPMAssertionID = 0
    IOPMAssertionDeclareUserActivity("Butler remote unlock" as CFString, kIOPMUserActiveLocal, &assertion)
    if assertion != 0 { IOPMAssertionRelease(assertion) }
}
func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success else { return nil }
    return value
}
func element(_ v: CFTypeRef?) -> AXUIElement? {
    guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(v, to: AXUIElement.self)
}
func secure(_ e: AXUIElement, _ pid: pid_t) -> Bool {
    var actual: pid_t = 0
    guard AXUIElementGetPid(e, &actual) == .success, actual == pid else { return false }
    return attribute(e, kAXRoleAttribute) as? String == kAXTextFieldRole && attribute(e, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
}
func loginTarget() throws -> (pid_t, AXUIElement) {
    guard screenState() == "locked", AXIsProcessTrusted(), CGPreflightPostEventAccess(),
          let login = NSWorkspace.shared.runningApplications.first(where: {
              $0.bundleIdentifier == "com.apple.loginwindow" && $0.bundleURL?.path == "/System/Library/CoreServices/loginwindow.app"
          }) else { throw Failure() }
    let target = AXUIElementCreateApplication(login.processIdentifier)
    // Only an already focused *secure* field in the system login process.
    // Do not guess coordinates, select another user, or type into other apps.
    let appFocus = element(attribute(target, kAXFocusedUIElementAttribute))
    let systemFocus = element(attribute(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute))
    guard let focused = hostScreenFocusedTarget(application: appFocus, system: systemFocus,
        isSecure: { secure($0, login.processIdentifier) }, same: { CFEqual($0, $1) }) else { throw Failure() }
    return (login.processIdentifier, focused)
}
func stillSafe(_ pid: pid_t, _ field: AXUIElement) -> Bool {
    guard screenState() == "locked", let login = NSRunningApplication(processIdentifier: pid),
          !login.isTerminated, login.bundleIdentifier == "com.apple.loginwindow" else { return false }
    guard let (focusedPid, focused) = try? loginTarget(), focusedPid == pid, CFEqual(focused, field) else { return false }
    return secure(field, pid)
}
func inputPassword() throws -> String {
    var input = FileHandle.standardInput.readData(ofLength: 4097)
    defer { input.resetBytes(in: 0..<input.count) }
    guard input.count <= 4096,
          let data = try JSONSerialization.jsonObject(with: input) as? [String: Any], data.count == 1,
          let password = data["password"] as? String, !password.isEmpty, password.utf8.count <= 128,
          !password.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else { throw Failure() }
    return password
}
func unlock(_ password: String) throws {
    guard !password.isEmpty, password.utf8.count <= 128,
          !password.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
          report().canUnlock else { throw Failure() }
    wake(); Thread.sleep(forTimeInterval: 0.4)
    let (pid, field) = try loginTarget()
    guard stillSafe(pid, field) else { throw Failure() }
    // Clear the password field, without a clipboard or global text injection.
    try key(0, pid: pid, flags: .maskCommand)
    try key(51, pid: pid)
    for character in password {
        guard stillSafe(pid, field) else { throw Failure() }
        try key(0, pid: pid, text: Array(String(character).utf16))
    }
    guard stillSafe(pid, field) else { throw Failure() }
    try key(36, pid: pid)
    for _ in 0..<40 { if screenState() != "locked" { break }; Thread.sleep(forTimeInterval: 0.1) }
}
func wakeLogin() throws {
    guard screenState() == "locked" else { throw Failure() }; wake()
    if AXIsProcessTrusted() && CGPreflightPostEventAccess(),
       NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier == "com.apple.loginwindow" && $0.bundleURL?.path == "/System/Library/CoreServices/loginwindow.app" }), screenState() == "locked" {
        // A modifier-only HID event wakes the system lock-screen presentation;
        // targeting loginwindow directly can leave the wallpaper overlay up.
        // No password/text is ever posted globally.
        try key(56)
    }
    Thread.sleep(forTimeInterval: 0.4)
}
func quickUnlock() throws {
    if screenState() == "unlocked" { return }
    guard screenState() == "locked", AXIsProcessTrusted(), CGPreflightPostEventAccess() else { throw Failure() }
    // The secret never leaves this process, including through stdout.
    let password = try credentials.load()
    try wakeLogin()
    for _ in 0..<20 {
        if screenState() == "unlocked" { return }
        if (try? loginTarget()) != nil { try unlock(password); return }
        Thread.sleep(forTimeInterval: 0.1)
    }
    throw Failure()
}
func remember() throws {
    let password = try inputPassword()
    guard screenState() == "unlocked" else { throw Failure() }
    let node = try ODNode(session: ODSession.default(), type: UInt32(kODNodeTypeLocalNodes))
    let record = try node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil)
    try record.verifyPassword(password)
    guard screenState() == "unlocked" else { throw Failure() }
    try credentials.save(password)
}
do {
    guard CommandLine.arguments.count == 2 else { throw Failure() }
    switch CommandLine.arguments[1] {
    case "status": break
    case "permissions":
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
    case "wake":
        try wakeLogin()
    case "lock":
        guard report().canLock else { throw Failure() }
        if let lock = lockFunction { lock() }
        else { try key(12, flags: [.maskControl, .maskCommand]) }
        for _ in 0..<30 { if screenState() == "locked" { break }; Thread.sleep(forTimeInterval: 0.1) }
    case "unlock": try unlock(inputPassword())
    case "remember": try remember()
    case "forget": try credentials.forget()
    case "quick-unlock": try quickUnlock()
    default: throw Failure()
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(report()))
} catch { exit(1) }
