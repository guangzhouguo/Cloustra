import Foundation

/// A single page in a Notability note.
struct NotePage {
    /// Path to the PDF behind this page. `nil` for a native page (blank Notability paper).
    let pdfPath: URL?

    /// Page number within the source PDF (1-based). `nil` for a native page.
    let pdfPageNumber: Int?

    /// Page number within the overall document (1-based).
    let documentPageNumber: Int

    /// Handwriting strokes that fall on this page, in document coordinates.
    var strokes: [HandwritingStroke]

    /// Positioned text (text boxes) that falls on this page, in document coordinates.
    var textObjects: [TextObject]

    /// Whether this is an original page from the imported PDF.
    let isOriginalPage: Bool

    /// Where this page sits in the document canvas, and how it is drawn.
    let geometry: PageGeometry

    /// A native page has no PDF behind it — its content is ink and text alone.
    var isNative: Bool { pdfPath == nil }
}
