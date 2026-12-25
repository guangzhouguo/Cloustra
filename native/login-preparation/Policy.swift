struct LoginCandidate {
    let index: Int
    let pid: Int32
    let secure: Bool
    let enabled: Bool
    let visible: Bool
}

enum LoginCandidateSelection<T> { case none, selected(T), unsafe }

func selectLoginCandidate(_ candidates: [LoginCandidate], expectedPID: Int32, complete: Bool) -> LoginCandidateSelection<Int> {
    guard complete, candidates.allSatisfy({ $0.pid == expectedPID }) else { return .unsafe }
    let usable = candidates.filter { $0.secure && $0.enabled && $0.visible }
    if usable.count > 1 { return .unsafe }
    return usable.first.map { .selected($0.index) } ?? .none
}

func loginPreparationMayTab<T>(selection: LoginCandidateSelection<T>, attempt: Int) -> Bool {
    if case .unsafe = selection { return false }
    return attempt == 2
}

func loginPreparationMayAct(state: String, accessibility: Bool, processVerified: Bool) -> Bool {
    state == "locked" && accessibility && processVerified
}

func loginPreparationFocusAllowsRecovery<T>(application: T?, system: T?, belongsToLogin: (T) -> Bool, isSecure: (T) -> Bool, same: (T,T) -> Bool) -> Bool {
    if let application = application, !belongsToLogin(application) { return false }
    if let system = system, !belongsToLogin(system) { return false }
    if let application = application, let system = system, isSecure(application), isSecure(system), !same(application, system) { return false }
    return true
}

enum LoginFocusRead<T> { case known(T?), failed }

func loginPreparationFocusReadsAllowRecovery<T>(application: LoginFocusRead<T>, system: LoginFocusRead<T>, belongsToLogin: (T) -> Bool, isSecure: (T) -> Bool, same: (T,T) -> Bool) -> Bool {
    guard case .known(let appFocus) = application, case .known(let systemFocus) = system else { return false }
    return loginPreparationFocusAllowsRecovery(application: appFocus, system: systemFocus, belongsToLogin: belongsToLogin, isSecure: isSecure, same: same)
}
