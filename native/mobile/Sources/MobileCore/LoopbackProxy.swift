import Foundation
import Network
import Security

/// Both cloud and a future qualified direct carrier use this byte contract.
public protocol MobileByteStream: Sendable {
    func send(_ bytes: Data) async throws
    func receive() async throws -> Data?
    func finish() async throws
    func cancel() async
}
extension CloudStream: MobileByteStream { }

public struct LocalProxyEndpoint: Sendable {
    public let port: UInt16
    public let username: String
    public let password: String
}

/// A private loopback CONNECT endpoint for the native page engine. It does not
/// resolve website names, decrypt TLS, cache responses or rewrite page content.
/// This is a TCP adapter, not a system VPN or a complete WebKit routing gate.
public actor LoopbackProxy {
    public typealias OpenStream = @Sendable (String, Int) async throws -> any MobileByteStream
    private let openStream: OpenStream
    private let queue = DispatchQueue(label: "Butler.Mobile.Proxy")
    private var listener: NWListener?
    private var startWaiter: CheckedContinuation<LocalProxyEndpoint, Error>?
    private var endpoint: LocalProxyEndpoint?
    private var credentials: (String, String)?
    private var closed = false
    private var clients: [UUID: (NWConnection, Task<Void, Never>)] = [:]

    public init(openStream: @escaping OpenStream) { self.openStream = openStream }

    deinit {
        listener?.cancel()
        for (socket, task) in clients.values { task.cancel(); socket.cancel() }
    }

    public func start() async throws -> LocalProxyEndpoint {
        guard !closed else { throw MobileBrowserError.unavailable }
        if let endpoint { return endpoint }
        guard listener == nil else { throw MobileBrowserError.busy }
        var secret = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, secret.count, &secret) == errSecSuccess else { throw MobileBrowserError.unavailable }
        credentials = ("butler", Data(secret).base64EncodedString())
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { connection.cancel(); return }
            Task { await self.accept(connection) }
        }
        listener.stateUpdateHandler = { [weak self] state in Task { await self?.changed(state) } }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { waiter in
                startWaiter = waiter; listener.start(queue: queue)
            }
        } onCancel: { Task { await self.stop() } }
    }

    private func changed(_ state: NWListener.State) {
        switch state {
        case .ready:
            guard !closed, let port = listener?.port?.rawValue, let credentials else { return }
            let value = LocalProxyEndpoint(port: port, username: credentials.0, password: credentials.1)
            endpoint = value; startWaiter?.resume(returning: value); startWaiter = nil
        case .failed(let error):
            startWaiter?.resume(throwing: error); startWaiter = nil; stop()
        default: break
        }
    }

    private func accept(_ socket: NWConnection) {
        guard !closed, endpoint != nil, clients.count < 64, let credentials else { socket.cancel(); return }
        let id = UUID(), open = openStream
        let auth = "Basic " + Data("\(credentials.0):\(credentials.1)".utf8).base64EncodedString()
        socket.start(queue: queue)
        let task = Task { [weak self] in
            await Self.serve(socket, authorization: auth, open: open)
            await self?.remove(id)
        }
        clients[id] = (socket, task)
    }

    private func remove(_ id: UUID) { clients.removeValue(forKey: id) }

    /// Closes pending handshakes and both directions of every live stream.
    /// A stopped owner cannot restart with credentials retained by old pages.
    public func stop() {
        guard !closed else { return }; closed = true
        listener?.cancel(); listener = nil; endpoint = nil; credentials = nil
        startWaiter?.resume(throwing: CancellationError()); startWaiter = nil
        for (socket, task) in clients.values { task.cancel(); socket.cancel() }
        clients.removeAll()
    }

    private static func serve(_ socket: NWConnection, authorization: String, open: OpenStream) async {
        var remote: (any MobileByteStream)?
        var connected = false
        // An unauthenticated peer cannot keep a slot occupied indefinitely.
        let deadline = Task {
            do { try await Task.sleep(nanoseconds: 10_000_000_000); socket.cancel() } catch { }
        }
        do {
            var decoder = ConnectRequestDecoder(authorization: authorization)
            var request: ConnectRequest?
            while request == nil {
                let (bytes, end) = try await read(socket)
                request = try decoder.append(bytes)
                if request == nil && end { throw ConnectError.malformed }
            }
            let target = request!
            let stream = try await open(target.host, target.port); remote = stream
            try Task.checkCancellation()
            try await write(socket, Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8))
            connected = true; deadline.cancel()
            if !target.prefix.isEmpty { try await stream.send(target.prefix) }
            try await withThrowingTaskGroup(of: Bool.self) { tasks in
                tasks.addTask {
                    while true {
                        let (bytes, end) = try await read(socket)
                        if !bytes.isEmpty { try await stream.send(bytes) }
                        if end { try await stream.finish(); return false }
                    }
                }
                tasks.addTask {
                    while let bytes = try await stream.receive() { try await write(socket, bytes) }
                    try await write(socket, nil, final: true)
                    return true
                }
                do {
                    let downstreamEnded = try await tasks.next()!
                    // Upstream FIN must still allow the response tail to drain.
                    if !downstreamEnded { _ = try await tasks.next() }
                    tasks.cancelAll(); socket.cancel()
                } catch { tasks.cancelAll(); socket.cancel(); await stream.cancel(); throw error }
            }
        } catch {
            if !connected, !Task.isCancelled {
                let status: String
                switch error {
                case ConnectError.unauthorized: status = "407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Butler\""
                case is ConnectError: status = "400 Bad Request"
                default: status = "502 Bad Gateway"
                }
                try? await write(socket, Data("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8), final: true)
            }
        }
        deadline.cancel(); socket.cancel(); await remote?.cancel()
    }

    // Each direction has one outstanding operation; reading resumes only once
    // the opposite send completes. User-space relay buffers stay at 16 KiB.
    private static func read(_ socket: NWConnection) async throws -> (Data, Bool) {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { waiter in
                socket.receive(minimumIncompleteLength: 1, maximumLength: 16384) { bytes, _, end, error in
                    if let error { waiter.resume(throwing: error) }
                    else { waiter.resume(returning: (bytes ?? Data(), end)) }
                }
            }
        } onCancel: { socket.cancel() }
    }

    private static func write(_ socket: NWConnection, _ bytes: Data?, final: Bool = false) async throws {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, Error>) in
                socket.send(content: bytes, contentContext: final ? .finalMessage : .defaultMessage, isComplete: true, completion: .contentProcessed { error in
                    if let error { waiter.resume(throwing: error) } else { waiter.resume() }
                })
            }
        } onCancel: { socket.cancel() }
    }
}
