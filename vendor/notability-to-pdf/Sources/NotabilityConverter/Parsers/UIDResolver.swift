import Foundation

/// Resolves CF$UID references in NSKeyedArchiver/GLKeyedArchiver plists
class UIDResolver {
    private let objects: [Any]
    private var resolvedCache: [Int: Any] = [:]

    init(objects: [Any]) {
        self.objects = objects
    }

    /// Resolve a UID reference to its actual object
    func resolve(_ uid: Int) -> Any {
        // Check cache first
        if let cached = resolvedCache[uid] {
            return cached
        }

        // Bounds check
        guard uid >= 0 && uid < objects.count else {
            return NSNull()
        }

        let object = objects[uid]

        // Handle NSNull/nil
        if object is NSNull || (object as? String) == "$null" {
            resolvedCache[uid] = NSNull()
            return NSNull()
        }

        // If it's a dictionary, check if it's a UID reference or actual object
        if let dict = object as? [String: Any] {
            if let uidValue = extractUID(from: dict) {
                // This is a reference to another object - guard against circular refs
                if uid == uidValue {
                    return NSNull()
                }
                let resolved = resolve(uidValue)
                resolvedCache[uid] = resolved
                return resolved
            } else {
                // This is an actual dictionary object, resolve all its values
                let resolved = resolveDict(dict)
                resolvedCache[uid] = resolved
                return resolved
            }
        }

        // If it's an array, resolve all elements
        if let array = object as? [Any] {
            let resolved = array.map { resolveValue($0) }
            resolvedCache[uid] = resolved
            return resolved
        }

        // Primitive value, return as-is
        resolvedCache[uid] = object
        return object
    }

    /// Resolve any value (could be UID reference, dict, array, or primitive)
    func resolveValue(_ value: Any) -> Any {
        // Handle CFKeyedArchiverUID objects directly
        // These are created by PropertyListSerialization when reading keyed archives
        let valueString = String(describing: value)
        if !(value is String), !(value is [Any]), !(value is [String: Any]),
           valueString.contains("CFKeyedArchiverUID") {
            // Check if this is an array of CFKeyedArchiverUID or a single one
            if !valueString.hasPrefix("(") {
                // Extract the UID value from the description
                // Format: <CFKeyedArchiverUID 0x... [0x...]>{value = N}
                if let range = valueString.range(of: "value = "),
                   let endRange = valueString.range(of: "}", range: range.upperBound..<valueString.endIndex) {
                    let uidStr = valueString[range.upperBound..<endRange.lowerBound]
                    if let uid = Int(uidStr) {
                        return resolve(uid)
                    }
                }
            }
        }

        if let dict = value as? [String: Any] {
            if let uid = extractUID(from: dict) {
                return resolve(uid)
            } else {
                return resolveDict(dict)
            }
        }

        if let array = value as? [Any] {
            return array.map { resolveValue($0) }
        }

        return value
    }

    /// Resolve all values in a dictionary
    private func resolveDict(_ dict: [String: Any]) -> [String: Any] {
        var resolved: [String: Any] = [:]
        for (key, value) in dict {
            resolved[key] = resolveValue(value)
        }
        return resolved
    }

    /// Extract UID value from a UID reference dictionary
    /// Returns nil if this is not a UID reference
    private func extractUID(from dict: [String: Any]) -> Int? {
        // CF$UID format: { "CF$UID": <integer> }
        if let uid = dict["CF$UID"] as? Int {
            return uid
        }

        // Sometimes nested: { "CF$UID": { "CF$UID": <integer> } }
        if let uidDict = dict["CF$UID"] as? [String: Any],
           let uid = uidDict["CF$UID"] as? Int {
            return uid
        }

        return nil
    }

    /// Get the class name for an object (if it has one)
    func className(for object: Any) -> String? {
        guard let dict = object as? [String: Any],
              let classObj = dict["$class"] as? [String: Any],
              let className = classObj["$classname"] as? String else {
            return nil
        }
        return className
    }

    /// Check if an object is of a specific class
    func isClass(_ object: Any, named className: String) -> Bool {
        guard let objectClass = self.className(for: object) else {
            return false
        }
        return objectClass == className
    }
}
