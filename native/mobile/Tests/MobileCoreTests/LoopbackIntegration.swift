import Foundation
import Darwin
import MobileCore

private actor OpenCounter {
    var value = 0
    var cancelled = false
    func increment() { value += 1 }
    func markCancelled() { cancelled = true }
}

func loopbackIntegration(open: @escaping @Sendable (String, Int) async throws -> CloudStream) async throws {
    let counter = OpenCounter()
    let proxy = LoopbackProxy { host, port in await counter.increment(); return try await open(host, port) }
    let endpoint = try await proxy.start()
    let auth = "Basic " + Data("\(endpoint.username):\(endpoint.password)".utf8).base64EncodedString()
    try await Task.detached {
        let client = try TestTCP(port: endpoint.port)
        try client.send(Data("CONNECT echo.example:443 HTTP/1.1\r\n\r\n".utf8))
        try isTrue(try client.untilEOF().starts(with: Data("HTTP/1.1 407".utf8)))
        client.close()
    }.value
    try equal(await counter.value, 0)
    try await Task.detached {
        let client = try TestTCP(port: endpoint.port)
        defer { client.close() }
        let payload = Data((0..<16384).map { UInt8($0 % 251) })
        try client.send(Data("CONNECT echo.example:443 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n".utf8) + payload)
        try equal(try client.readHeader(), "HTTP/1.1 200 Connection Established\r\n\r\n")
        try equal(try client.read(count: payload.count), payload)
        for _ in 0..<32 { try client.send(payload); try equal(try client.read(count: payload.count), payload) }
        client.finish()
        try equal(try client.untilEOF(), Data("last bytes".utf8))
    }.value
    try equal(await counter.value, 1)
    print("PASS loopback proxy authentication, 528 KiB original bytes, half-close tail")

    let active = try await Task.detached {
        let client = try TestTCP(port: endpoint.port)
        try client.send(Data("CONNECT idle.example:443 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n".utf8))
        _ = try client.readHeader()
        return client
    }.value
    await proxy.stop()
    try await Task.detached { defer { active.close() }; try equal(try active.untilEOF(), Data()) }.value
    do { _ = try await proxy.start(); throw CheckFailure(description: "closed proxy restarted with old credentials") }
    catch is CheckFailure { throw CheckFailure(description: "closed proxy restarted") } catch { }
    print("PASS stopping proxy terminates live streams without reconnect")

    let pendingCounter = OpenCounter()
    let opening = LoopbackProxy { _, _ in
        await pendingCounter.increment()
        do { try await Task.sleep(nanoseconds: 30_000_000_000) }
        catch { await pendingCounter.markCancelled(); throw error }
        throw MobileBrowserError.unavailable
    }
    let pendingEndpoint = try await opening.start()
    let pendingAuth = "Basic " + Data("\(pendingEndpoint.username):\(pendingEndpoint.password)".utf8).base64EncodedString()
    let waiting = try await Task.detached {
        let client = try TestTCP(port: pendingEndpoint.port)
        try client.send(Data("CONNECT idle.example:443 HTTP/1.1\r\nProxy-Authorization: \(pendingAuth)\r\n\r\n".utf8))
        return client
    }.value
    for _ in 0..<100 { if await pendingCounter.value > 0 { break }; try await Task.sleep(nanoseconds: 10_000_000) }
    try equal(await pendingCounter.value, 1)
    await opening.stop()
    try await Task.detached { defer { waiting.close() }; try equal(try waiting.untilEOF(), Data()) }.value
    for _ in 0..<100 { if await pendingCounter.cancelled { break }; try await Task.sleep(nanoseconds: 10_000_000) }
    try isTrue(await pendingCounter.cancelled)
    print("PASS cancellation closes pending upstream handshake")
}

// Blocking socket operations stay on detached test tasks, never the UI thread.
// Timeouts keep a broken transport from hanging the regression suite.
final class TestTCP: @unchecked Sendable {
    private var fd: Int32
    init(port: UInt16) throws {
        fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw CheckFailure(description: "socket") }
        var timeout = timeval(tv_sec: 5, tv_usec: 0), yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes)))
        var address = sockaddr_in(); address.sin_family = sa_family_t(AF_INET); address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &address) { pointer in pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        if result != 0 { close(); throw CheckFailure(description: "connect") }
    }
    deinit { close() }
    func close() { if fd >= 0 { Darwin.close(fd); fd = -1 } }
    func finish() { shutdown(fd, SHUT_WR) }
    func send(_ bytes: Data) throws {
        try bytes.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count {
                let count = Darwin.send(fd, raw.baseAddress!.advanced(by: sent), raw.count - sent, 0)
                guard count > 0 else { throw CheckFailure(description: "send \(errno)") }; sent += count
            }
        }
    }
    func read(count: Int) throws -> Data {
        var value = Data()
        while value.count < count {
            var buffer = [UInt8](repeating: 0, count: min(16384, count - value.count))
            let n = recv(fd, &buffer, buffer.count, 0)
            guard n > 0 else { throw CheckFailure(description: "early EOF/read \(errno)") }
            value.append(contentsOf: buffer.prefix(n))
        }
        return value
    }
    func readHeader() throws -> String {
        var bytes = Data()
        while !bytes.suffix(4).elementsEqual([13, 10, 13, 10]), bytes.count < 16384 { bytes += try read(count: 1) }
        return String(decoding: bytes, as: UTF8.self)
    }
    func untilEOF() throws -> Data {
        var data = Data(), buffer = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = recv(fd, &buffer, buffer.count, 0)
            if n == 0 { return data }
            guard n > 0 else { throw CheckFailure(description: "EOF read failed \(errno)") }
            data.append(contentsOf: buffer.prefix(n))
        }
    }
}
