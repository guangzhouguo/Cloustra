import Foundation
import CoreGraphics

/// Parser for typed text (attributedString) in Notability notes
class TextParser {

    /// Parse typed text from richText dictionary
    static func parseText(from richText: [String: Any]) -> [TextObject] {

        // Try newer format first (NBAttributedBackingString) - preferred in newer notes
        if let backingString = richText["NBAttributedBackingString"] as? [String: Any] {
            let result = parseBackingString(backingString, pageLayoutArray: richText["pageLayoutArray"] as? [String: Any])
            if !result.isEmpty {
                return result
            }
        }

        // Try older format (attributedString)
        if let attrString = richText["attributedString"] as? [String: Any] {
            let result = parseAttributedString(attrString)
            return result
        }

        return []
    }

    /// Parse older format attributedString (NSDictionary with stringKey/subRangesKey)
    private static func parseAttributedString(_ attrString: [String: Any]) -> [TextObject] {

        // Extract the main text string
        // In very old format (v4), NS.object.0 is a plain String
        // In newer old format, NS.object.0 is a Dict with NS.bytes Data
        let fullText: String

        if let directString = attrString["NS.object.0"] as? String {
            // Very old format (v4) - direct string
            fullText = directString
        } else if let stringObj = attrString["NS.object.0"] as? [String: Any],
                  let textData = stringObj["NS.bytes"] as? Data,
                  let text = String(data: textData, encoding: .utf8) {
            // Newer old format - Data in NS.bytes
            fullText = text
        } else {
            return []
        }


        // Extract formatting ranges
        guard let subRangesObj = attrString["NS.object.1"] as? [String: Any] else {
            // Return text with default formatting
            return [createDefaultTextObject(fullText)]
        }

        // Parse sub-ranges array
        let ranges = parseSubRanges(subRangesObj, fullText: fullText)

        if ranges.isEmpty {
            return [createDefaultTextObject(fullText)]
        }

        // For now, create one TextObject with all runs on page 1
        // TODO: Parse page associations from text metadata
        return [TextObject(runs: ranges, documentPageNumber: 1, position: nil, boxFont: nil, boxColor: nil, boxSize: nil)]
    }

    /// Parse newer format NBAttributedBackingString
    private static func parseBackingString(_ backingString: [String: Any], pageLayoutArray: [String: Any]?) -> [TextObject] {
        // Extract the backing string (text content)
        guard let backingStringCoding = backingString["NBAttributedBackingStringCodingKey"] as? [String: Any],
              let keys = backingStringCoding["NS.keys"] as? [Any],
              let objects = backingStringCoding["NS.objects"] as? [Any],
              keys.count == objects.count else {
            return []
        }

        // Convert the key-value arrays into a dictionary (same format as old attributedString)
        var attrString: [String: Any] = [:]
        for (i, key) in keys.enumerated() {
            if let keyStr = key as? String {
                // Map to the old format's naming convention
                // "stringKey" -> "NS.object.0" (the text data)
                // "subRangesKey" -> "NS.object.1" (the formatting ranges)
                if keyStr == "stringKey" {
                    attrString["NS.object.0"] = objects[i]
                } else if keyStr == "subRangesKey" {
                    attrString["NS.object.1"] = objects[i]
                }
            }
        }

        // Verify we have the required components
        guard let stringObj = attrString["NS.object.0"] as? [String: Any],
              let textData = stringObj["NS.bytes"] as? Data,
              let fullText = String(data: textData, encoding: .utf8) else {
            return []
        }

        // Extract formatting ranges (if present)
        guard let subRangesObj = attrString["NS.object.1"] as? [String: Any] else {
            // Return text with default formatting
            return [createDefaultTextObject(fullText)]
        }

        // Parse sub-ranges array (reuse existing parser)
        let ranges = parseSubRanges(subRangesObj, fullText: fullText)

        if ranges.isEmpty {
            return [createDefaultTextObject(fullText)]
        }

        // For now, create one TextObject with all runs on page 1
        // For flow text (reflowable notes), position is nil and text flows from top
        // TODO: Parse page associations from pageLayoutArray for multi-page notes
        return [TextObject(runs: ranges, documentPageNumber: 1, position: nil, boxFont: nil, boxColor: nil, boxSize: nil)]
    }

    /// Parse formatting ranges from subRangesKey array.
    ///
    /// The array arrives in either encoding: modern notes use a single `NS.objects` array,
    /// older ones use `NS.object.0`, `NS.object.1`, ... Missing the modern form here is not
    /// harmless — the run list comes back empty and the caller falls back to a default
    /// Helvetica 12, which silently mis-sizes every line of the note's typed text.
    private static func parseSubRanges(_ subRangesObj: [String: Any], fullText: String) -> [TextRun] {
        var entries: [[String: Any]] = []

        if let objects = subRangesObj["NS.objects"] as? [Any] {
            entries = objects.compactMap { $0 as? [String: Any] }
        } else {
            var index = 0
            while let rangeDict = subRangesObj["NS.object.\(index)"] as? [String: Any] {
                entries.append(rangeDict)
                index += 1
            }
        }

        return entries.compactMap { parseTextRun($0, fullText: fullText) }
    }

    /// Parse a single text run from a range dictionary
    private static func parseTextRun(_ rangeDict: [String: Any], fullText: String) -> TextRun? {
        // Convert NSDictionary format if needed (NS.keys/NS.objects arrays)
        let dict = convertNSDictionary(rangeDict)

        // Detect format: v4 uses "subRangeRangeKey", newer uses "NSRange" or similar
        // Check if we have the v4 keys directly
        let isV4Format = dict["subRangeRangeKey"] != nil

        // Extract range
        let rangeStr: String?
        if isV4Format {
            // v4: subRangeRangeKey contains the range string
            rangeStr = dict["subRangeRangeKey"] as? String
        } else {
            // Newer: Look for range in various possible keys
            rangeStr = dict["NSRange"] as? String ?? dict["range"] as? String
        }

        guard let rangeStr = rangeStr else {
            return nil
        }

        let range = parseNSRange(from: rangeStr)

        // Extract font info. nil (not a default) when the run records none, so the
        // renderer can distinguish "no style stored" from a real font.
        var fontName: String? = nil
        var fontSize: CGFloat? = nil

        if isV4Format {
            // subRangeFontKey is a font dict in either encoding: named attributes
            // (NSFontNameAttribute/NSFontSizeAttribute) or positional NS.object.N.
            if let fontDict = (dict["subRangeFontKey"] as? [String: Any]).map({ convertNSDictionary($0) }) {
                if let name = fontDict["NSFontNameAttribute"] as? String ?? fontDict["NS.object.0"] as? String {
                    fontName = name
                }
                if let size = fontDict["NSFontSizeAttribute"] as? Double ?? fontDict["NS.object.1"] as? Double {
                    fontSize = CGFloat(size)
                } else if let size = fontDict["NSFontSizeAttribute"] as? Int ?? fontDict["NS.object.1"] as? Int {
                    fontSize = CGFloat(size)
                }
            }
        } else {
            // Newer: font dict at "font" or "NSFont" key
            if let fontDict = dict["font"] as? [String: Any] ?? dict["NSFont"] as? [String: Any] {
                if let name = fontDict["fontName"] as? String ?? fontDict["name"] as? String {
                    fontName = name
                }
                if let size = fontDict["fontSize"] as? Double ?? fontDict["size"] as? Double {
                    fontSize = CGFloat(size)
                } else if let size = fontDict["fontSize"] as? Int ?? fontDict["size"] as? Int {
                    fontSize = CGFloat(size)
                }
            }
        }

        let font: TextFont? = (fontName != nil || fontSize != nil)
            ? TextFont(name: fontName ?? "Helvetica", size: fontSize ?? 12)
            : nil

        // Extract color info; nil when the run records none.
        var color: CGColor? = nil

        if isV4Format {
            // v4: subRangeColorCrossPlatformKey (comma-separated RGBA string), or
            // subRangeColorKey (an archived UIColor with UIRed/UIGreen/UIBlue components).
            if let colorStr = dict["subRangeColorCrossPlatformKey"] as? String {
                let components = colorStr.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) ?? 0.0 }
                if components.count >= 4 {
                    color = CGColor(red: CGFloat(components[0]), green: CGFloat(components[1]),
                                  blue: CGFloat(components[2]), alpha: CGFloat(components[3]))
                }
            } else if let colorDict = (dict["subRangeColorKey"] as? [String: Any]).map({ convertNSDictionary($0) }),
                      colorDict["UIRed"] != nil || colorDict["UIGreen"] != nil || colorDict["UIBlue"] != nil {
                let r = (colorDict["UIRed"] as? Double) ?? 0.0
                let g = (colorDict["UIGreen"] as? Double) ?? 0.0
                let b = (colorDict["UIBlue"] as? Double) ?? 0.0
                let a = (colorDict["UIAlpha"] as? Double) ?? 1.0
                color = CGColor(red: CGFloat(r), green: CGFloat(g), blue: CGFloat(b), alpha: CGFloat(a))
            }
        } else {
            // Newer: color dict with UIRed/UIGreen/UIBlue
            if let colorDict = dict["color"] as? [String: Any] ?? dict["NSColor"] as? [String: Any] {
                let r = (colorDict["UIRed"] as? Double) ?? 0.0
                let g = (colorDict["UIGreen"] as? Double) ?? 0.0
                let b = (colorDict["UIBlue"] as? Double) ?? 0.0
                let a = (colorDict["UIAlpha"] as? Double) ?? 1.0

                color = CGColor(red: CGFloat(r), green: CGFloat(g), blue: CGFloat(b), alpha: CGFloat(a))
            }
        }

        // subRangeRangeKey is an NSRange, so it indexes UTF-16 units, not Characters.
        let source = fullText as NSString
        guard range.location >= 0, range.location <= source.length else { return nil }
        let clamped = NSRange(location: range.location,
                              length: min(range.length, source.length - range.location))
        let text = source.substring(with: clamped)

        return TextRun(text: text, range: clamped, font: font, color: color)
    }

    /// Parse NSRange from string format "{location, length}"
    private static func parseNSRange(from string: String) -> NSRange {
        let cleaned = string.trimmingCharacters(in: CharacterSet(charactersIn: "{}"))
        let components = cleaned.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }

        guard components.count == 2,
              let location = Int(components[0]),
              let length = Int(components[1]) else {
            return NSRange(location: 0, length: 0)
        }

        return NSRange(location: location, length: length)
    }

    /// Create a default text object with no formatting (style left nil so the renderer
    /// applies box caption style or its own default)
    private static func createDefaultTextObject(_ text: String) -> TextObject {
        let range = NSRange(location: 0, length: text.count)
        let run = TextRun(text: text, range: range, font: nil, color: nil)

        return TextObject(runs: [run], documentPageNumber: 1, position: nil, boxFont: nil, boxColor: nil, boxSize: nil)
    }

    /// Convert NSDictionary format to regular Swift dictionary
    /// Modern format: {"NS.keys": [...], "NS.objects": [...]}
    /// Old format: {"NS.key.0": ..., "NS.key.1": ..., "NS.object.0": ..., "NS.object.1": ...}
    private static func convertNSDictionary(_ dict: [String: Any]) -> [String: Any] {
        // Modern format: parallel arrays
        if let keys = dict["NS.keys"] as? [Any],
           let values = dict["NS.objects"] as? [Any],
           keys.count == values.count {
            var result: [String: Any] = [:]
            for i in 0..<keys.count {
                if let key = keys[i] as? String {
                    result[key] = values[i]
                }
            }
            return result
        }

        // Old format: NS.key.0, NS.key.1, ...
        var result: [String: Any] = [:]
        var index = 0
        while let key = dict["NS.key.\(index)"] as? String,
              let value = dict["NS.object.\(index)"] {
            result[key] = value
            index += 1
        }
        if !result.isEmpty {
            return result
        }

        // Not an NSDictionary format, return as-is
        return dict
    }
}
