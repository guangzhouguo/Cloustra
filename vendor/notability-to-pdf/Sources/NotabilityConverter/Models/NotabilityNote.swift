import Foundation

/// Represents a complete Notability note with all its content
struct NotabilityNote {
    let path: URL
    let name: String
    let subject: String
    let tags: [String]
    let creationDate: Date
    let modifiedDate: Date
    let pages: [NotePage]
    let images: [ImageObject]
}
