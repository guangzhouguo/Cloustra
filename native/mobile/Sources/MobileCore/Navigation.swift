import Foundation

/// Shared desktop chrome adapts control density, never switches to a phone bar.
public struct BrowserLayout: Sendable {
    public let compactControls: Bool
    public var tabWidth: Double { compactControls ? 150 : 220 }
    public init(width: Double) { compactControls = width < 700 }
}

public enum BrowserAddress {
    public static func resolve(_ text: String) throws -> URL {
        let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else { throw MobileBrowserError.invalidAddress }
        let scheme = URLComponents(string: input)?.scheme?.lowercased()
        if let scheme, ["http", "https"].contains(scheme) {
            guard let url = URL(string: input),
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else {
                throw MobileBrowserError.invalidAddress
            }
            var canonical = URLComponents(url: url, resolvingAgainstBaseURL: false)
            canonical?.scheme = scheme
            guard let result = canonical?.url else { throw MobileBrowserError.invalidAddress }
            return result
        }
        if let scheme, ["javascript", "file", "data", "about", "blob", "chrome", "ws", "wss"].contains(scheme) {
            throw MobileBrowserError.invalidAddress
        }
        if input.contains("://") { throw MobileBrowserError.invalidAddress }
        if !input.contains(where: { $0.isWhitespace }), input.contains("."), !input.contains("@"),
           let url = URL(string: "https://" + input), let host = url.host, host.contains("."),
           url.user == nil, url.password == nil { return url }
        var url = URLComponents(string: "https://www.google.com/search")!
        url.queryItems = [URLQueryItem(name: "q", value: input)]
        guard let result = url.url else { throw MobileBrowserError.invalidAddress }
        return result
    }
}

/// Page observations never overwrite an active edit. Selecting another tab
/// discards that tab's address draft instead of submitting it in the new tab.
public struct AddressDraft: Sendable {
    public var text = ""
    public private(set) var isEditing = false
    private var tab: UUID?
    public init() {}
    public mutating func beginEditing() { isEditing = true }
    public mutating func endEditing() { isEditing = false }
    public mutating func observe(tab id: UUID?, url: String) {
        if id != tab { tab = id; isEditing = false }
        if !isEditing { text = url }
    }
}

public enum MobileBrowserError: Error, LocalizedError {
    case invalidAddress, invalidPairing, invalidStream, busy, unavailable
    public var errorDescription: String? {
        switch self {
        case .invalidAddress: return "请输入有效的网址或搜索内容。"
        case .invalidPairing: return "云舱连接配置无效，请重新连接。"
        case .invalidStream: return "主机数据连接已中断。"
        case .busy: return "上一项数据操作尚未完成。"
        case .unavailable: return "原生网络连接尚未就绪。"
        }
    }
}
