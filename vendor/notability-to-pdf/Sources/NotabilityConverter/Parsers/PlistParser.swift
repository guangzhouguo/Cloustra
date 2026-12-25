import Foundation

/// Parser for NSKeyedArchiver/GLKeyedArchiver binary plists
class PlistParser {
    enum PlistError: Error {
        case fileNotFound(URL)
        case invalidFormat
        case missingObjects
        case missingTop
    }

    /// Load and parse a plist file
    static func parse(_ url: URL) throws -> [String: Any] {
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw PlistError.fileNotFound(url)
        }

        let data = try Data(contentsOf: url)
        return try parse(data: data)
    }

    /// Parse plist from Data
    static func parse(data: Data) throws -> [String: Any] {
        // Deserialize the plist
        guard let plist = try? PropertyListSerialization.propertyList(
            from: data,
            options: [],
            format: nil
        ) as? [String: Any] else {
            throw PlistError.invalidFormat
        }

        return plist
    }

    /// Parse and resolve a keyed archive plist
    static func parseKeyedArchive(_ url: URL) throws -> Any {
        let plist = try parse(url)
        return try resolveKeyedArchive(plist)
    }

    /// Resolve the keyed archive structure (follows CF$UID references)
    static func resolveKeyedArchive(_ plist: [String: Any]) throws -> Any {
        // Extract the $objects array
        guard let objects = plist["$objects"] as? [Any] else {
            throw PlistError.missingObjects
        }

        // Extract the $top dictionary
        guard let top = plist["$top"] as? [String: Any] else {
            throw PlistError.missingTop
        }

        // Create UID resolver
        let resolver = UIDResolver(objects: objects)

        // Resolve the top-level object(s)
        // Note: resolveValue will follow CF$UID references recursively
        var resolved: [String: Any] = [:]
        for (key, value) in top {
            resolved[key] = resolver.resolveValue(value)
        }

        return resolved
    }

    /// Extract a specific key from the resolved archive
    static func extractValue(from archive: Any, key: String) -> Any? {
        guard let dict = archive as? [String: Any] else {
            return nil
        }
        return dict[key]
    }

    /// Extract the root object from a keyed archive
    /// For most Notability plists, this is at "$0" or "root"
    static func extractRoot(from archive: Any) -> Any? {
        guard let dict = archive as? [String: Any] else {
            return nil
        }

        // Try "$0" first (GLKeyedArchiver)
        if let root = dict["$0"] {
            return root
        }

        // Try "root" (NSKeyedArchiver)
        if let root = dict["root"] {
            return root
        }

        return nil
    }
}
