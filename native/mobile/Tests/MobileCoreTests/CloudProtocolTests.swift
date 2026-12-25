import Foundation
import MobileCore

final class CloudProtocolTests {
    func testBinaryCannotPrecedeConnectedAndEndCannotRepeat() throws {
        var early = CloudReceiver()
        try throwsError(try early.consume(.data(Data([1]))))
        var receiver = CloudReceiver()
        try equal(try receiver.consume(.string("{\"type\":\"connected\"}")), .connected)
        try equal(try receiver.consume(.data(Data([0, 255, 10]))), .bytes(Data([0, 255, 10])))
        try equal(try receiver.consume(.string("{\"type\":\"end\"}")), .end)
        try throwsError(try receiver.consume(.data(Data([2]))))
        try throwsError(try receiver.consume(.string("{\"type\":\"end\"}")))
    }

    func testFrameBoundAndMalformedControls() throws {
        for message in [URLSessionWebSocketTask.Message.data(Data(repeating: 1, count: 16385)),
                        .data(Data()), .string("{\"type\":\"connected\",\"extra\":true}"), .string("[]"), .string("garbage")] {
            var receiver = CloudReceiver()
            _ = try receiver.consume(.string("{\"type\":\"connected\"}"))
            try throwsError(try receiver.consume(message))
        }
    }

    func testCookieIsBoundToExactHomeOriginAndEventsPath() throws {
        let home = URL(string: "https://butler.example:8445/computers/abc/")!
        let cookie = makeCookie(domain: "butler.example")
        let request = try CloudConnection(home: home, cookie: cookie).request
        let defaultCookie = HTTPCookie(properties: [.name: "__Host-butler-public", .value: "fixture", .domain: "butler.example", .path: "/", .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
        let defaultRequest = try CloudConnection(home: home, cookie: defaultCookie).request
        try equal(defaultRequest.value(forHTTPHeaderField: "Cookie"), "__Host-butler-public=fixture")
        try equal(request.url?.absoluteString, "wss://butler.example:8445/computers/abc/events")
        try equal(request.value(forHTTPHeaderField: "Origin"), "https://butler.example:8445")
        try equal(request.value(forHTTPHeaderField: "Sec-WebSocket-Protocol"), "butler-native-tcp-v1")
        try throwsError(try CloudConnection(home: home, cookie: makeCookie(domain: "another.example")))
        try throwsError(try CloudConnection(home: URL(string: "http://butler.example/")!, cookie: cookie))
        try throwsError(try CloudConnection(home: URL(string: "https://name:secret@butler.example/")!, cookie: cookie))
    }

    func testOnlySupportedPublicPortRequestsAreEncoded() throws {
        let value = try JSONSerialization.jsonObject(with: Data(CloudConnection.openMessage(host: "example.com", port: 443).utf8)) as! [String: Any]
        try equal(value["host"] as? String, "example.com")
        try equal(value["port"] as? Int, 443)
        for host in ["", "example.com/path", "user@example.com", "a\nb"] {
            try throwsError(try CloudConnection.openMessage(host: host, port: 443))
        }
        try throwsError(try CloudConnection.openMessage(host: "example.com", port: 22))
    }

    private func makeCookie(domain: String) -> HTTPCookie {
        HTTPCookie(properties: [.name: "__Host-butler-public-test", .value: "fixture", .domain: domain,
                               .path: "/", .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
    }
}
