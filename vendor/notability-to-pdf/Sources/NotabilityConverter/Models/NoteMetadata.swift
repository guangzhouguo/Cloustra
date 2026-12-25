import Foundation

/// Metadata extracted from metadata.plist
struct NoteMetadata {
    /// Note name/title
    let name: String

    /// Subject/folder (e.g., "Billing", "unsortedNotesKey")
    let subject: String

    /// Tags array (empty if no tags)
    let tags: [String]

    /// Creation date
    let creationDate: Date

    /// Last modification date
    let modifiedDate: Date

    /// Whether note has audio recording
    let hasRecording: Bool

    /// Note UUID
    let uuid: String?

    /// File size in bytes
    let size: Int

    /// Document version
    let documentVersion: Int
}
