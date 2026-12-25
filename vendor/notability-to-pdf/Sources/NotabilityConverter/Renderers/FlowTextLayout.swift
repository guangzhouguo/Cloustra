import Foundation
import CoreGraphics
import AppKit

/// Lays typed "flow" text out down the document canvas.
///
/// Unlike a text box, flow text carries no origin: Notability lays it out from the top of
/// the canvas and lets it run. Blank lines are how the user pushes it onto a later page —
/// one 12-page note has 227 leading newlines before 43 characters of text, and
/// that is what puts that text on page 6.
///
/// The layout is **page-aware**, because Notability's is:
///   * a line that will not fit in what is left of a page moves whole to the next page —
///     it is never split across the break, and
///   * an inline image occupies vertical space, so text resumes below it.
/// Laying the text out as one uncut column instead leaves a line straddling each page
/// boundary. It gets drawn on the earlier page and clipped, which reads as "the first
/// line at the top of the page is missing".
enum FlowTextLayout {
    /// The text column belongs to the PAGE, not the canvas: flow text word-wraps at the
    /// page boundary. Measured off Notability's own renders, the left edge of typed text is
    /// 15pt on every note from a 262.5pt canvas to a 768pt one, and a full line reaches
    /// ~596pt on a 612pt page. Both constants are in EXPORT points.
    ///
    /// Expressing the column in document units instead makes it shrink as the canvas grows,
    /// so the text wraps early — on a 262.5pt-canvas note, 113pt early.
    ///
    /// (Font size is a different matter: it IS stored in document units and does scale with
    /// the canvas. Confirmed by human alignment across a 3x range of canvas widths, where
    /// the typed text needed no scale correction at all.)
    enum Export {
        /// Left edge of the text column, in export points.
        static let leftMargin: CGFloat = 15
        /// Gap between the text column and the right edge of the page, in export points.
        static let rightMargin: CGFloat = 16

        /// Width of the text column on a page of this width.
        static func columnWidth(pageWidth: CGFloat) -> CGFloat {
            max(pageWidth - leftMargin - rightMargin, 1)
        }
    }

    /// Notability advances each line by `fontSize * this`.
    ///
    /// TextKit's own line height is close but *rounds to whole points* (GillSans 14.82pt
    /// gives 17.0 rather than 17.26). That 0.26pt/line error compounds: a note with 227
    /// leading blank lines drifts ~59pt, enough to land its text on the wrong page.
    /// So TextKit is used for wrapping only, and lines are advanced by this instead.
    ///
    /// KNOWN WRONG for wide-canvas notes — see the note on `lay(out:)`.
    static let lineHeightFactor: CGFloat = 1.1641

    /// The pages text flows through, in document coordinates. Pages beyond the known ones
    /// are blank paper of `trailingHeight`, so the text can always run on.
    struct Pagination {
        let bands: [(top: CGFloat, height: CGFloat)]
        let trailingHeight: CGFloat

        /// Bottom of the page that `y` sits on.
        func pageBottom(at y: CGFloat) -> CGFloat {
            for band in bands where y < band.top + band.height {
                return band.top + band.height
            }
            guard trailingHeight > 0 else { return .greatestFiniteMagnitude }
            let covered = bands.last.map { $0.top + $0.height } ?? 0
            guard y >= covered else { return covered }
            let index = floor((y - covered) / trailingHeight)
            return covered + (index + 1) * trailingHeight
        }
    }

    /// A band of the canvas that text cannot occupy — an inline image.
    struct Obstacle {
        let top: CGFloat
        let bottom: CGFloat
    }

    /// One laid-out line, positioned on the document canvas.
    struct Line {
        let text: NSAttributedString
        /// Top of the line, in document coordinates.
        let documentY: CGFloat
        /// Line height, in document coordinates.
        let height: CGFloat
    }

    /// Lay flow text out down the canvas, in document coordinates.
    ///
    /// TextKit does the wrapping — it gets blank lines and mixed fonts right, which
    /// hand-rolled line stepping does not — and this walks the resulting lines down the
    /// pages, skipping page breaks and images.
    ///
    /// KNOWN LIMITATION: the text is laid out in document units and scaled per page like
    /// ink. Notability instead renders typed text at a size that does NOT depend on the
    /// note's canvas width — measured, a stored 14.82pt GillSans has an 18.2pt line pitch
    /// whether the canvas is 768 or 565 wide, where this gives 13.75pt on a 768 canvas.
    /// Rendering it at the constant size fixes those notes (a pure-text note goes from 0.26
    /// to 0.84 overlap with Notability's own render) but then produces MORE lines than
    /// Notability and inflates the page count, so the line count has to be reconciled at the
    /// same time. Not yet done.
    /// - Parameters:
    ///   - pageWidth: the exported page width, which is what the text wraps against.
    ///   - pageScale: document -> export scale for a portrait page, used to express the
    ///     page's column on the canvas.
    static func lay(out textObjects: [TextObject],
                    pageWidth: CGFloat,
                    pageScale: CGFloat,
                    pagination: Pagination,
                    obstacles: [Obstacle] = []) -> [Line] {
        guard pageScale > 0 else { return [] }
        let full = NSMutableAttributedString()
        for textObj in textObjects {
            for run in textObj.runs where !run.text.isEmpty {
                // Flow text has no enclosing box; a style-less run gets the default.
                let font = run.font ?? TextFont(name: "Helvetica", size: 12)
                let color = run.color ?? CGColor(red: 0, green: 0, blue: 0, alpha: 1)
                let attributes: [NSAttributedString.Key: Any] = [
                    .font: NSFont(name: font.name, size: font.size)
                        ?? NSFont.systemFont(ofSize: font.size),
                    .foregroundColor: NSColor(cgColor: color) ?? .black
                ]
                full.append(NSAttributedString(string: run.text, attributes: attributes))
            }
        }
        guard full.length > 0 else { return [] }

        let columnWidth = Export.columnWidth(pageWidth: pageWidth) / pageScale
        let storage = NSTextStorage(attributedString: full)
        let container = NSTextContainer(size: CGSize(width: columnWidth, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        let manager = NSLayoutManager()
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        manager.ensureLayout(for: container)

        let sortedObstacles = obstacles.sorted { $0.top < $1.top }
        var lines: [Line] = []
        var glyph = 0
        var cursorY: CGFloat = 0

        while glyph < manager.numberOfGlyphs {
            var lineRange = NSRange()
            _ = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &lineRange)
            let charRange = manager.characterRange(forGlyphRange: lineRange, actualGlyphRange: nil)
            let text = full.attributedSubstring(from: charRange)
            let height = lineHeight(of: text, in: full, at: charRange.location)

            // Only a line with something on it is moved. A blank line is whitespace: it
            // advances the cursor and is allowed to fall across a page break or an image,
            // exactly as it collapses in Notability. Pushing blank lines too would carry a
            // whole run of them onto the next page and shove the real text down it.
            if !text.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                cursorY = place(height: height, from: cursorY,
                                pagination: pagination, obstacles: sortedObstacles)
            }
            lines.append(Line(text: text, documentY: cursorY, height: height))
            cursorY += height
            glyph = NSMaxRange(lineRange)
        }
        return lines
    }

    /// Find where a line of `height` actually goes, pushing it past any image it would
    /// land on and past a page break it would straddle.
    private static func place(height: CGFloat,
                              from start: CGFloat,
                              pagination: Pagination,
                              obstacles: [Obstacle]) -> CGFloat {
        var y = start
        // Each move can push the line onto a new obstacle or over a page break, so settle.
        for _ in 0..<16 {
            var moved = false

            for obstacle in obstacles where y < obstacle.bottom && y + height > obstacle.top {
                y = obstacle.bottom
                moved = true
            }

            let bottom = pagination.pageBottom(at: y)
            if height > 0, y + height > bottom, bottom.isFinite {
                y = bottom
                moved = true
            }

            if !moved { break }
        }
        return y
    }

    /// Line height for a laid-out line, from the font's own metrics — unrounded, because
    /// TextKit's `defaultLineHeight` rounds to whole points and that error compounds over
    /// the hundreds of blank lines these notes carry. A blank line has no glyphs of its
    /// own, so its height comes from the font in effect at that point in the string.
    private static func lineHeight(of line: NSAttributedString,
                                   in full: NSAttributedString,
                                   at location: Int) -> CGFloat {
        let source = line.length > 0 ? line : full
        let index = line.length > 0 ? 0 : min(location, max(full.length - 1, 0))
        guard full.length > 0,
              let font = source.attribute(.font, at: index, effectiveRange: nil) as? NSFont else {
            return 0
        }
        return font.pointSize * lineHeightFactor
    }
}
