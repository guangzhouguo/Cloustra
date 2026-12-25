import Foundation

/// Parser for Notability metadata.plist files
class MetadataParser {
    enum MetadataError: Error {
        case invalidStructure
        case missingRequiredField(String)
    }

    /// Parse metadata.plist from a .nbn bundle
    static func parse(_ nbnPath: URL) throws -> NoteMetadata {
        let metadataPath = nbnPath.appendingPathComponent("metadata.plist")

        // Parse the keyed archive
        let archive = try PlistParser.parseKeyedArchive(metadataPath)

        // Extract root object
        guard let root = PlistParser.extractRoot(from: archive) else {
            throw MetadataError.invalidStructure
        }

        guard let rootDict = root as? [String: Any] else {
            throw MetadataError.invalidStructure
        }

        // Extract required fields
        guard let name = extractString(rootDict, key: "noteName") else {
            throw MetadataError.missingRequiredField("noteName")
        }

        guard let subject = extractString(rootDict, key: "noteSubject") else {
            throw MetadataError.missingRequiredField("noteSubject")
        }

        guard let creationDate = extractDate(rootDict, key: "noteCreationDateKey") else {
            throw MetadataError.missingRequiredField("noteCreationDateKey")
        }

        guard let modifiedDate = extractDate(rootDict, key: "noteModifiedDateKey") else {
            throw MetadataError.missingRequiredField("noteModifiedDateKey")
        }

        // Extract optional fields
        let tagsString = extractString(rootDict, key: "noteTags") ?? ""
        let tags = tagsString.isEmpty ? [] : tagsString.components(separatedBy: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }

        let hasRecording = extractBool(rootDict, key: "noteHasRecordingKey") ?? false
        let uuid = extractString(rootDict, key: "uuidKey")
        let size = extractInt(rootDict, key: "noteSizeKey") ?? 0
        let documentVersion = extractInt(rootDict, key: "documentVersion") ?? 1

        return NoteMetadata(
            name: name,
            subject: subject,
            tags: tags,
            creationDate: creationDate,
            modifiedDate: modifiedDate,
            hasRecording: hasRecording,
            uuid: uuid,
            size: size,
            documentVersion: documentVersion
        )
    }

    // MARK: - Helper Methods

    private static func extractString(_ dict: [String: Any], key: String) -> String? {
        // Direct string
        if let str = dict[key] as? String {
            return str
        }

        // NSMutableString format: { "NS.string": "value" }
        if let strDict = dict[key] as? [String: Any],
           let str = strDict["NS.string"] as? String {
            return str
        }

        return nil
    }

    private static func extractDate(_ dict: [String: Any], key: String) -> Date? {
        // NSDate format: { "NS.time": <CFAbsoluteTime> }
        if let dateDict = dict[key] as? [String: Any],
           let time = dateDict["NS.time"] as? Double {
            // Convert CFAbsoluteTime to Date
            // CFAbsoluteTime is seconds since Jan 1, 2001 00:00:00 GMT
            return Date(timeIntervalSinceReferenceDate: time)
        }

        return nil
    }

    private static func extractBool(_ dict: [String: Any], key: String) -> Bool? {
        return dict[key] as? Bool
    }

    private static func extractInt(_ dict: [String: Any], key: String) -> Int? {
        return dict[key] as? Int
    }
}
