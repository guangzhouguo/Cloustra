import Foundation
import CoreGraphics

/// The paper a note is written on. Selects the exported page size.
/// From `documentPaperAttributes.paperSize`; notes with no paper attributes are Letter.
enum Paper {
    case letter
    case a4

    init(paperSize: String?) {
        self = paperSize?.lowercased() == "a4" ? .a4 : .letter
    }

    /// Width of an exported portrait page.
    var portraitWidth: CGFloat { self == .a4 ? 595.28 : 612 }

    /// Width of an exported landscape page.
    var landscapeWidth: CGFloat { self == .a4 ? 841.89 : 792 }

    /// A page with no PDF behind it — blank Notability paper.
    /// Measured as exactly constant per paper size across the library.
    var nativePageSize: CGSize {
        self == .a4 ? CGSize(width: 595.28, height: 841.89)
                    : CGSize(width: 612, height: 803.25)
    }
}

/// Where one page sits in the document canvas, and how it is drawn.
///
/// A note is a single continuous canvas `canvasWidth` points wide (top-left origin,
/// Y down). Strokes, text boxes and media are all stored in these *document*
/// coordinates and span the whole note. Pages tile the canvas vertically.
///
/// Each page is `canvasWidth` wide in document space but exports at its own width
/// (portrait vs landscape differ), so the document→export scale is **per page**.
struct PageGeometry {
    /// Size of the exported page.
    let exportSize: CGSize

    /// Scale applied to the source PDF when drawing it into the page.
    let contentScale: CGFloat

    /// Where the scaled source PDF is drawn, in PDF coordinates (origin bottom-left).
    /// Non-zero for pages Notability centres rather than stretches.
    let contentOrigin: CGPoint

    /// Top of this page's band in document coordinates.
    let docTop: CGFloat

    /// Height of this page's band in document coordinates.
    let docHeight: CGFloat

    /// Document → export scale for this page.
    let scale: CGFloat

    /// Does a document-space Y fall on this page?
    func contains(documentY y: CGFloat) -> Bool {
        y >= docTop && y < docTop + docHeight
    }

    /// Map a document-space point onto this page, in PDF coordinates (origin bottom-left).
    func project(_ p: CGPoint) -> CGPoint {
        let x = p.x * scale + Self.originOffset.x
        let yFromTop = (p.y - docTop) * scale + Self.originOffset.y
        return CGPoint(x: x, y: exportSize.height - yFromTop)
    }

    /// Fixed offset between the document canvas origin and the exported page origin,
    /// in export points. Fitted against Notability's own renders and stable across notes.
    static let originOffset = CGPoint(x: 12, y: -4)
}

/// Builds the page bands of a note's document canvas.
enum CanvasLayout {
    /// Canvas width for a note that carries no `reflowState`, guessed from how old the
    /// note's format is. Notes written on the old 768pt canvas kept `formatVersion` 2 (or
    /// none); the reflowable format that came in at version 4 used a ~574pt canvas.
    ///
    /// This matters far more than it looks. The canvas width scales the typed text, so
    /// guessing 768 for a version-4 note renders its text ~25% too small — which is what
    /// the "typed text is too small" reports were, all along. Getting the guess right takes
    /// those notes from 0.33 to 0.73 overlap with Notability's own render, several of them
    /// to ~1.00. Notes that DO carry a canvas width are unaffected either way.
    static func legacyCanvasWidth(formatVersion: Int?) -> CGFloat {
        (formatVersion ?? 0) >= 4 ? 574 : 768
    }

    /// Exported size of a page, and the transform used to draw its source PDF into it.
    ///
    /// Notability treats imported PDFs in two ways, selected by `PDFFile.version`:
    /// v2 pages are scaled to fill the page width; v1 pages are drawn at their natural
    /// size and centred (only scaled down if they are wider than the page).
    static func pageSize(source: CGSize?, version: Int?, paper: Paper) -> (size: CGSize, scale: CGFloat, origin: CGPoint) {
        guard let source, source.width > 0, source.height > 0 else {
            return (paper.nativePageSize, 1, .zero)
        }

        if source.width > source.height {
            let scale = paper.landscapeWidth / source.width
            return (CGSize(width: paper.landscapeWidth, height: source.height * scale), scale, .zero)
        }

        let pageWidth = paper.portraitWidth
        let fit = pageWidth / source.width
        // v1 keeps the source at 1:1 (only shrinking an oversized page); v2 fills the width.
        let scale = (version ?? 1) >= 2 ? fit : min(1, fit)
        let size = CGSize(width: pageWidth, height: source.height * scale)
        let origin = CGPoint(x: (size.width - source.width * scale) / 2,
                             y: (size.height - source.height * scale) / 2)
        return (size, scale, origin)
    }

    /// Stack pages into document-space bands.
    static func bands(pageSizes: [(size: CGSize, scale: CGFloat, origin: CGPoint)],
                      canvasWidth: CGFloat) -> [PageGeometry] {
        var geometries: [PageGeometry] = []
        var docTop: CGFloat = 0
        for page in pageSizes {
            let scale = page.size.width / canvasWidth
            let docHeight = scale > 0 ? page.size.height / scale : page.size.height
            geometries.append(PageGeometry(
                exportSize: page.size,
                contentScale: page.scale,
                contentOrigin: page.origin,
                docTop: docTop,
                docHeight: docHeight,
                scale: scale
            ))
            docTop += docHeight
        }
        return geometries
    }
}
