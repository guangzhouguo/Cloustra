import Foundation

/// A read of an existing document, never a new visit. Does not expose arbitrary
/// JavaScript execution or read cookies/storage. Visible text is website data.
public struct PageSnapshot: Codable, Sendable {
    public struct Link: Codable, Sendable {
        public let text: String
        public let url: String
    }
    public let url: String
    public let title: String
    public let text: String
    public let links: [Link]
    public let truncated: Bool
}
