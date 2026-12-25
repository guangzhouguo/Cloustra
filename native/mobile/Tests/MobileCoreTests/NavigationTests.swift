import Foundation
import MobileCore

final class NavigationTests {
    func testOriginalQueriesAndSearchCharactersAreNotRewritten() throws {
        try equal(try BrowserAddress.resolve("https://arxiv.org/pdf/2303.08774?download=1#page=2").absoluteString,
                       "https://arxiv.org/pdf/2303.08774?download=1#page=2")
        let uppercase = try BrowserAddress.resolve("HTTPS://example.com/a?q=A%2BB")
        try equal(uppercase.scheme, "https")
        try equal(URLComponents(url: uppercase, resolvingAgainstBaseURL: false)?.percentEncodedQuery, "q=A%2BB")
        let search = URLComponents(url: try BrowserAddress.resolve("引力 & a+b?"), resolvingAgainstBaseURL: false)!
        try equal(search.path, "/search")
        try equal(search.queryItems, [URLQueryItem(name: "q", value: "引力 & a+b?")])
        try equal(try BrowserAddress.resolve("arxiv.org/list/gr-qc/new").host, "arxiv.org")
        try equal(try BrowserAddress.resolve("example.com:443/path").absoluteString, "https://example.com:443/path")
        let operatorQuery = URLComponents(url: try BrowserAddress.resolve("site:arxiv.org"), resolvingAgainstBaseURL: false)!
        try equal(operatorQuery.queryItems, [URLQueryItem(name: "q", value: "site:arxiv.org")])
    }

    func testRejectsNonWebsiteSchemesAndEmbeddedCredentials() throws {
        for input in ["", "javascript:alert(1)", "file:///etc/hosts", "https://name:secret@example.com/", "https://", "data:text/html,abc"] {
            try throwsError(try BrowserAddress.resolve(input), input)
        }
    }

    func testObservationsDoNotEraseTypingButSwitchingTabsDoes() throws {
        let first = UUID(), second = UUID()
        var draft = AddressDraft()
        draft.observe(tab: first, url: "https://example.com/")
        draft.beginEditing()
        draft.text = "unfinished query"
        draft.observe(tab: first, url: "https://example.com/redirect")
        try equal(draft.text, "unfinished query")
        draft.observe(tab: second, url: "https://arxiv.org/")
        try equal(draft.text, "https://arxiv.org/")
        try isFalse(draft.isEditing)
    }

    func testDesktopControlsAdaptToNarrowWindows() throws {
        for (width, tabWidth) in [(320.0, 150.0), (393, 150), (600, 150), (1024, 220), (1366, 220)] {
            try equal(BrowserLayout(width: width).tabWidth, tabWidth)
        }
    }
}
