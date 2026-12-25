import Foundation

package final class CloudSessionDelegate: NSObject, URLSessionTaskDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
    package func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                            newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // Do not send pairing credentials to a redirect, even on the same host.
        completionHandler(nil)
    }
    package func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
        if protocolName != "butler-native-tcp-v1" { webSocketTask.cancel(with: .protocolError, reason: nil) }
    }
}

/// A demand-read, original-byte connection. There is no background collection,
/// reconnection, destination DNS lookup or request replay. Callers await each
/// send and receive, with at most one outstanding operation per direction.
public actor CloudStream {
    private let session: URLSession
    private let socket: URLSessionWebSocketTask
    private var receiver = CloudReceiver()
    private var reading = false, writing = false, readEnded = false, writeEnded = false, closed = false

    private init(session: URLSession, socket: URLSessionWebSocketTask) { self.session = session; self.socket = socket }
    deinit { socket.cancel(with: .goingAway, reason: nil); session.invalidateAndCancel() }

    public static func open(connection: CloudConnection, host: String, port: Int) async throws -> CloudStream {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false; config.httpCookieStorage = nil; config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 10
        let session = URLSession(configuration: config, delegate: CloudSessionDelegate(), delegateQueue: nil)
        return try await connect(request: connection.request, session: session, host: host, port: port)
    }

    package static func connect(request: URLRequest, session: URLSession, host: String, port: Int) async throws -> CloudStream {
        let message: String
        do { message = try CloudConnection.openMessage(host: host, port: port); try Task.checkCancellation() }
        catch { session.invalidateAndCancel(); throw error }
        let socket = session.webSocketTask(with: request)
        socket.maximumMessageSize = 16384
        let stream = CloudStream(session: session, socket: socket)
        socket.resume()
        let deadline = Task {
            do { try await Task.sleep(nanoseconds: 10_000_000_000); socket.cancel(with: .goingAway, reason: nil) } catch { }
        }
        defer { deadline.cancel() }
        do { try await stream.handshake(message); return stream }
        catch { await stream.cancel(); throw error }
    }

    private func handshake(_ message: String) async throws {
        let socket = self.socket
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try await socket.send(.string(message))
            guard try receiver.consume(await socket.receive()) == .connected else { throw MobileBrowserError.invalidStream }
        } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
    }

    public func send(_ bytes: Data) async throws {
        guard !closed, !writeEnded, !bytes.isEmpty, bytes.count <= 16384 else { throw MobileBrowserError.invalidStream }
        guard !writing else { throw MobileBrowserError.busy }
        writing = true; defer { writing = false }
        let socket = self.socket
        do {
            try await withTaskCancellationHandler {
                try Task.checkCancellation(); try await socket.send(.data(bytes))
            } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
        } catch { cancel(); throw error }
    }

    public func receive() async throws -> Data? {
        if readEnded { return nil }
        guard !closed else { throw MobileBrowserError.invalidStream }
        guard !reading else { throw MobileBrowserError.busy }
        reading = true; defer { reading = false }
        let socket = self.socket
        do {
            let message = try await withTaskCancellationHandler {
                try Task.checkCancellation(); return try await socket.receive()
            } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
            switch try receiver.consume(message) {
            case .bytes(let bytes): return bytes
            case .end: readEnded = true; cancel(); return nil
            case .connected: throw MobileBrowserError.invalidStream
            }
        } catch { cancel(); throw error }
    }

    public func finish() async throws {
        guard !closed, !writeEnded else { throw MobileBrowserError.invalidStream }
        guard !writing else { throw MobileBrowserError.busy }
        writing = true; writeEnded = true; defer { writing = false }
        let socket = self.socket
        do {
            try await withTaskCancellationHandler {
                try Task.checkCancellation(); try await socket.send(.string("{\"type\":\"end\"}"))
            } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
        } catch { cancel(); throw error }
    }

    public func cancel() {
        guard !closed else { return }
        closed = true; socket.cancel(with: .goingAway, reason: nil); session.invalidateAndCancel()
    }
}
