import Foundation
import CoreGraphics

/// Represents a run of formatted text.
/// font/color are nil when the archive recorded no explicit style for the run — the
/// renderer then falls back to the enclosing box's caption style, then to a default.
/// (A run's own style must win when present: a legacy text box records its true font on
/// the run and an unrelated caption font on the box, and rendering the caption font
/// mis-sizes every line, drifting later lines off the page.)
struct TextRun {
    let text: String
    let range: NSRange
    let font: TextFont?
    let color: CGColor?
}

/// Font information for text
struct TextFont {
    let name: String
    let size: CGFloat

    var isItalic: Bool {
        name.lowercased().contains("italic")
    }

    var isBold: Bool {
        name.lowercased().contains("bold")
    }
}

/// Represents typed text in a Notability note
struct TextObject {
    let runs: [TextRun]
    let documentPageNumber: Int
    let position: CGPoint?  // Position on page, if available

    // Text box metadata (overrides run formatting if present)
    let boxFont: TextFont?  // Font for the entire text box
    let boxColor: CGColor?  // Color for the entire text box
    let boxSize: CGSize?    // Unscaled content size

    /// Full text content (all runs combined)
    var fullText: String {
        runs.map { $0.text }.joined()
    }
}
