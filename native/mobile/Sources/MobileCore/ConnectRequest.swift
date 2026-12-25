import Foundation

package enum ConnectError: Error { case malformed, unauthorized, oversized }
package struct ConnectRequest: Equatable {
    package let host: String
    package let port: Int
    package let prefix: Data
}

/// Only interprets the local CONNECT envelope. Website TLS/HTTP bytes are opaque.
package struct ConnectRequestDecoder {
    private var bytes = Data()
    private let authorization: String
    private var completed = false
    package init(authorization: String) { self.authorization = authorization }

    package mutating func append(_ chunk: Data) throws -> ConnectRequest? {
        guard !completed else { throw ConnectError.malformed }
        bytes.append(chunk)
        guard let end = bytes.range(of: Data([13, 10, 13, 10])) else {
            guard bytes.count <= 16384 else { throw ConnectError.oversized }
            return nil
        }
        guard end.upperBound <= 16384 else { throw ConnectError.oversized }
        let header = bytes[..<end.lowerBound]
        guard header.allSatisfy({ $0 == 13 || $0 == 10 || ($0 >= 32 && $0 < 127) }) else { throw ConnectError.malformed }
        let lines = String(decoding: header, as: UTF8.self).components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ", omittingEmptySubsequences: false)
        guard first.count == 3, first[0] == "CONNECT", ["HTTP/1.1", "HTTP/1.0"].contains(first[2]),
              !first[1].contains(where: { "/@?#\\".contains($0) }),
              let url = URLComponents(string: "https://" + first[1]),
              var host = url.host, let port = url.port, [80, 443].contains(port) else { throw ConnectError.malformed }
        // Foundation includes brackets for IPv6; the gateway expects a host.
        if host.hasPrefix("["), host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
        _ = try CloudConnection.openMessage(host: host, port: port)
        var credentials: [String] = []
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { throw ConnectError.malformed }
            let name = line[..<colon].lowercased()
            guard name.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }) else { throw ConnectError.malformed }
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if name == "proxy-authorization" { credentials.append(value) }
            if name == "transfer-encoding" || (name == "content-length" && value != "0") { throw ConnectError.malformed }
        }
        guard credentials.count == 1, constantTimeEqual(credentials[0], authorization) else { throw ConnectError.unauthorized }
        completed = true
        let prefix = Data(bytes[end.upperBound...]); bytes.removeAll(keepingCapacity: false)
        return ConnectRequest(host: host, port: port, prefix: prefix)
    }
}

private func constantTimeEqual(_ lhs: String, _ rhs: String) -> Bool {
    let a = Array(lhs.utf8), b = Array(rhs.utf8)
    guard a.count == b.count else { return false }
    return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
}
