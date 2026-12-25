import Foundation

/// Shared vCard/iCalendar TEXT escaping and UTF-8 octet folding. Never let a
/// contact name or event description introduce a second property or component.
public enum BackupText {
    public static func escape(_ value: String) -> String {
        let normalized = value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let cleaned = String(String.UnicodeScalarView(normalized.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0) || $0 == "\n" || $0 == "\t"
        }))
        return cleaned.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\n", with: "\\n")
            .replacingOccurrences(of: ";", with: "\\;")
            .replacingOccurrences(of: ",", with: "\\,")
    }

    public static func document(_ lines: [String]) -> Data {
        var output = ""
        for line in lines {
            var count = 0
            for scalar in line.unicodeScalars {
                let text = String(scalar), length = text.utf8.count
                if count + length > 75 { output += "\r\n "; count = 1 }
                output += text; count += length
            }
            output += "\r\n"
        }
        return Data(output.utf8)
    }

    /// URI-valued fields do not use TEXT's comma/semicolon escaping.
    public static func uri(_ value: String) -> String {
        value.unicodeScalars.map { scalar in
            if CharacterSet.controlCharacters.contains(scalar) || scalar == " " || scalar == "\\" {
                return String(scalar).utf8.map { String(format: "%%%02X", $0) }.joined()
            }
            return String(scalar)
        }.joined()
    }
}
