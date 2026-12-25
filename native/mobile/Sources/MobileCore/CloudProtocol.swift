import Foundation

/// Credentials stay in memory. Cookie matching is exact, not suffix-based.
public struct CloudConnection {
    public let request: URLRequest
    public init(home: URL, cookie: HTTPCookie) throws {
        guard home.scheme == "https", let host = home.host, !host.isEmpty,
              home.user == nil, home.password == nil, home.query == nil, home.fragment == nil,
              home.path.isEmpty || home.absoluteString.hasSuffix("/"),
              cookie.domain.lowercased() == host.lowercased(), cookie.path == "/", cookie.isSecure, cookie.isHTTPOnly,
              Self.isPairingCookie(cookie.name),
              cookie.expiresDate.map({ $0 > Date() }) ?? true,
              !cookie.value.isEmpty, cookie.value.utf8.allSatisfy({ $0 > 32 && $0 < 127 && ![34, 44, 59, 92].contains($0) }) else {
            throw MobileBrowserError.invalidPairing
        }
        var origin = URLComponents(); origin.scheme = "https"; origin.host = host; origin.port = home.port
        guard let originString = origin.string, let events = URL(string: "events", relativeTo: home)?.absoluteURL,
              var socket = URLComponents(url: events, resolvingAgainstBaseURL: false) else { throw MobileBrowserError.invalidPairing }
        socket.scheme = "wss"
        guard let endpoint = socket.url else { throw MobileBrowserError.invalidPairing }
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("butler-native-tcp-v1", forHTTPHeaderField: "Sec-WebSocket-Protocol")
        request.setValue(originString, forHTTPHeaderField: "Origin")
        request.setValue("\(cookie.name)=\(cookie.value)", forHTTPHeaderField: "Cookie")
        self.request = request
    }

    private static func isPairingCookie(_ name: String) -> Bool {
        ["__Host-butler-public", "__Host-butler-preview"].contains { name == $0 || name.hasPrefix($0 + "-") }
    }

    public static func openMessage(host: String, port: Int) throws -> String {
        guard !host.isEmpty, host.utf8.count <= 253, [80, 443].contains(port),
              !host.contains(where: { $0.isWhitespace || "/@?#\\".contains($0) }) else { throw MobileBrowserError.invalidAddress }
        // The authenticated Mac gateway owns DNS resolution and public-address
        // validation. Never resolve the destination on the phone first.
        let data = try JSONSerialization.data(withJSONObject: ["type": "open", "host": host, "port": port])
        return String(decoding: data, as: UTF8.self)
    }
}

public enum CloudEvent: Equatable { case connected, bytes(Data), end }

public struct CloudReceiver {
    private enum Phase { case initial, open, ended }
    private var phase = Phase.initial
    public init() {}
    public mutating func consume(_ message: URLSessionWebSocketTask.Message) throws -> CloudEvent {
        switch message {
        case .data(let bytes):
            guard phase == .open, !bytes.isEmpty, bytes.count <= 16384 else { throw MobileBrowserError.invalidStream }
            return .bytes(bytes)
        case .string(let text):
            guard text.utf8.count <= 16384,
                  let value = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: String],
                  value.count == 1 else { throw MobileBrowserError.invalidStream }
            if value["type"] == "connected", phase == .initial { phase = .open; return .connected }
            if value["type"] == "end", phase == .open { phase = .ended; return .end }
            throw MobileBrowserError.invalidStream
        @unknown default: throw MobileBrowserError.invalidStream
        }
    }
}
