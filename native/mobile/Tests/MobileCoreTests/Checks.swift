import Foundation

struct CheckFailure: Error, CustomStringConvertible { let description: String }
func equal<T: Equatable>(_ actual: T, _ expected: T, file: StaticString = #fileID, line: UInt = #line) throws {
    guard actual == expected else { throw CheckFailure(description: "\(file):\(line): \(actual) != \(expected)") }
}
func isTrue(_ value: Bool, file: StaticString = #fileID, line: UInt = #line) throws { try equal(value, true, file: file, line: line) }
func isFalse(_ value: Bool, file: StaticString = #fileID, line: UInt = #line) throws { try equal(value, false, file: file, line: line) }
func throwsError<T>(_ expression: @autoclosure () throws -> T, _ label: String = "", file: StaticString = #fileID, line: UInt = #line) throws {
    do { _ = try expression() } catch { return }
    throw CheckFailure(description: "\(file):\(line): expected rejection \(label)")
}

@main struct Checks {
    static func main() async {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--cleanup-profile", let profile = UUID(uuidString: CommandLine.arguments[2]) {
            do { try await cleanupTestProfile(profile); return } catch { print("FAIL fixture profile cleanup: \(error)"); exit(1) }
        }
        do { try await runChecks() } catch { print("FAIL \(error)"); exit(1) }
    }
    @MainActor static func runChecks() async throws {
        let n = NavigationTests(), c = CloudProtocolTests()
        let cases: [(String, () throws -> Void)] = [
            ("original queries and search", n.testOriginalQueriesAndSearchCharactersAreNotRewritten),
            ("URL rejection", n.testRejectsNonWebsiteSchemesAndEmbeddedCredentials),
            ("address editing isolation", n.testObservationsDoNotEraseTypingButSwitchingTabsDoes),
            ("shared desktop control density", n.testDesktopControlsAdaptToNarrowWindows),
            ("stream ordering and EOF", c.testBinaryCannotPrecedeConnectedAndEndCannotRepeat),
            ("bounded frames", c.testFrameBoundAndMalformedControls),
            ("origin scoped pairing", c.testCookieIsBoundToExactHomeOriginAndEventsPath),
            ("destination encoding", c.testOnlySupportedPublicPortRequestsAreEncoded)
        ]
        var failures = 0
        for (name, run) in cases {
            do { try run(); print("PASS \(name)") }
            catch { failures += 1; print("FAIL \(name): \(error)") }
        }
        if failures > 0 { throw CheckFailure(description: "\(failures) shared checks failed") }
        print("\(cases.count) shared-core checks passed")
        try backupTextChecks()
        try proxyParserChecks()
        try await cloudIntegration()
        try workspaceChecks()
        try await trustedHomeChecks()
    }
}
