import Foundation

// Pure decision logic, shared with native regression fixtures. A missing lock
// flag means unlocked only after both active-console records are verified.
func hostScreenState(session: [String: Any]?, consoleUsers: [[String: Any]]?, uid: UInt32, frontmost: String?) -> String {
    func yes(_ value: Any?) -> Bool { (value as? NSNumber)?.boolValue == true }
    func sameUser(_ row: [String: Any]) -> Bool {
        ((row["kCGSSessionUserIDKey"] ?? row["kCGSessionUserIDKey"]) as? NSNumber)?.uint32Value == uid
    }
    guard let session = session else { return "unknown" }
    guard sameUser(session), yes(session["kCGSSessionOnConsoleKey"]), yes(session["kCGSessionLoginDoneKey"]) else { return "no-user" }
    guard let users = consoleUsers, let active = users.first(where: { sameUser($0) && yes($0["kCGSSessionOnConsoleKey"]) && yes($0["kCGSessionLoginDoneKey"]) }) else { return "unknown" }
    if let first = session["CGSSessionUniqueSessionUUID"] as? String, let second = active["CGSSessionUniqueSessionUUID"] as? String, first != second { return "unknown" }
    let sessionLock = session["CGSSessionScreenIsLocked"] as? NSNumber, consoleLock = active["CGSSessionScreenIsLocked"] as? NSNumber
    if let a = sessionLock, let b = consoleLock, a.boolValue != b.boolValue { return "unknown" }
    if yes(sessionLock) || yes(consoleLock) { return "locked" }
    if frontmost == "com.apple.loginwindow" { return "unknown" }
    return "unlocked"
}

// loginwindow can omit its application focus after display sleep while the
// system-wide focused element remains available. Never accept conflicting
// observations or any element that is not the verified secure login field.
func hostScreenFocusedTarget<T>(application: T?, system: T?, isSecure: (T) -> Bool, same: (T,T) -> Bool) -> T? {
    if let application = application {
        guard isSecure(application) else { return nil }
        if let system = system { guard same(application, system) else { return nil } }
        return application
    }
    guard let system = system, isSecure(system) else { return nil }
    return system
}
