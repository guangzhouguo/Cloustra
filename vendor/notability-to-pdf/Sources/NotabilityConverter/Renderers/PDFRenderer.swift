import Foundation
import PDFKit
import CoreGraphics
import AppKit

/// Renders a note's pages to PDF, drawing handwriting, images and typed text onto
/// each page using the note's document-canvas geometry (see `DocumentCanvas.swift`).
///
/// Pages are drawn straight into a PDF context that streams to disk. The source PDF of a
/// page is replayed into it with `drawPDFPage`, which copies the page's content stream:
/// its text layer stays selectable and its images keep their original compression and
/// resolution. Ink and typed text are drawn as vectors on top.
///
/// The renderer used to draw each page into an `NSImage` and wrap the bitmap in a
/// `PDFPage(image:)`. That flattened every scanned note into a picture of itself —
/// unsearchable, and downsampled from ~300dpi to the page's own ~72dpi. It also held
/// every page in memory until the note was written, which stalled long notes.
class PDFRenderer {
    enum RenderError: Error {
        case renderingFailed
        case outputWriteFailed
        case noPages
    }

    /// Render a parsed note to a single output PDF.
    static func render(_ note: ParsedNote, outputPath: URL) throws {
        guard !note.pages.isEmpty else { throw RenderError.noPages }

        guard let consumer = CGDataConsumer(url: outputPath as CFURL) else {
            throw RenderError.outputWriteFailed
        }
        // The per-page media box is set in beginPDFPage; this one is only a default.
        var defaultBox = CGRect(origin: .zero, size: note.pages[0].geometry.exportSize)
        guard let context = CGContext(consumer: consumer, mediaBox: &defaultBox, nil) else {
            throw RenderError.renderingFailed
        }

        for page in note.pages {
            renderPage(page, images: note.images, flowLines: note.flowLines, in: context)
        }

        context.closePDF()
    }

    /// Draw one page: the source PDF (if any), then ink, images and typed text on top.
    private static func renderPage(_ page: NotePage,
                                   images: [ImageObject],
                                   flowLines: [FlowTextLayout.Line],
                                   in context: CGContext) {
        let geometry = page.geometry
        let pageRect = CGRect(origin: .zero, size: geometry.exportSize)

        var box = pageRect
        let pageInfo = [kCGPDFContextMediaBox as String: Data(bytes: &box, count: MemoryLayout<CGRect>.size)]
        context.beginPDFPage(pageInfo as CFDictionary)

        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(pageRect)

        drawSourcePage(page, in: context, geometry: geometry)
        drawStrokes(page.strokes, in: context, geometry: geometry)
        drawImages(images.filter { geometry.contains(documentY: $0.bounds.minY) },
                   in: context, geometry: geometry)
        drawTextBoxes(page.textObjects, in: context, geometry: geometry)
        drawFlowText(flowLines, in: context, geometry: geometry)

        context.endPDFPage()
    }

    // MARK: - The page's source PDF

    /// Replay the page's source PDF into the output. `drawPDFPage` copies the source's
    /// content stream rather than rasterising it, so text and compressed images survive.
    private static func drawSourcePage(_ page: NotePage,
                                       in context: CGContext,
                                       geometry: PageGeometry) {
        guard let pdfPath = page.pdfPath,
              let pageNumber = page.pdfPageNumber,
              let sourceDoc = PDFDocumentCache.document(at: pdfPath),
              let sourcePage = sourceDoc.page(at: pageNumber - 1),
              let cgPage = sourcePage.pageRef else {
            return
        }

        context.saveGState()
        context.translateBy(x: geometry.contentOrigin.x, y: geometry.contentOrigin.y)
        context.scaleBy(x: geometry.contentScale, y: geometry.contentScale)
        // The page geometry is derived from the media box's *size*, so a box whose origin
        // is not (0,0) has to be shifted onto the page origin to match.
        let mediaBox = cgPage.getBoxRect(.mediaBox)
        context.translateBy(x: -mediaBox.origin.x, y: -mediaBox.origin.y)
        context.drawPDFPage(cgPage)
        context.restoreGState()
    }

    // MARK: - Ink

    private static func drawStrokes(_ strokes: [HandwritingStroke],
                                    in context: CGContext,
                                    geometry: PageGeometry) {
        guard !strokes.isEmpty else { return }
        context.saveGState()
        context.setLineCap(.round)
        context.setLineJoin(.round)

        for stroke in strokes {
            guard stroke.points.count >= 2 else { continue }

            context.setStrokeColor(stroke.color)
            // Ink is stored in document coordinates, so its width scales with the page.
            context.setLineWidth(stroke.width * geometry.scale)
            context.setAlpha(stroke.style == .highlighter ? 0.3 : 1.0)

            let path = CGMutablePath()
            path.move(to: geometry.project(stroke.points[0]))
            for point in stroke.points.dropFirst() {
                path.addLine(to: geometry.project(point))
            }
            context.addPath(path)
            context.strokePath()
        }

        context.restoreGState()
    }

    // MARK: - Images

    private static func drawImages(_ images: [ImageObject],
                                   in context: CGContext,
                                   geometry: PageGeometry) {
        guard !images.isEmpty else { return }
        context.saveGState()

        for imageObj in images {
            guard FileManager.default.fileExists(atPath: imageObj.path.path),
                  let source = CGImageSourceCreateWithURL(imageObj.path as CFURL, nil),
                  let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
                continue
            }

            // documentOrigin is the top-left of the image on the canvas; project both
            // corners so the rect lands the right way up in PDF coordinates.
            let topLeft = geometry.project(CGPoint(x: imageObj.bounds.minX, y: imageObj.bounds.minY))
            let bottomRight = geometry.project(CGPoint(x: imageObj.bounds.maxX, y: imageObj.bounds.maxY))
            let rect = CGRect(x: topLeft.x, y: bottomRight.y,
                              width: bottomRight.x - topLeft.x,
                              height: topLeft.y - bottomRight.y)
            context.draw(cgImage, in: rect)
            drawCaption(imageObj, below: rect, in: context, scale: geometry.scale)
        }

        context.restoreGState()
    }

    /// A photo's caption is note content; Notability draws it centered under the image.
    private static func drawCaption(_ imageObj: ImageObject, below rect: CGRect,
                                    in context: CGContext, scale: CGFloat) {
        guard let caption = imageObj.caption, !caption.isEmpty else { return }
        let font = imageObj.captionFont ?? TextFont(name: "Helvetica", size: 12)
        let size = font.size * scale
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont(name: font.name, size: size) ?? NSFont.systemFont(ofSize: size),
            .foregroundColor: NSColor(cgColor: imageObj.captionColor
                ?? CGColor(red: 0, green: 0, blue: 0, alpha: 1)) ?? .black
        ]
        let attributed = NSAttributedString(string: caption, attributes: attributes)
        let textSize = attributed.boundingRect(
            with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin]).size
        // rect.minY is the image's bottom edge in PDF coordinates; hang the caption below it.
        let origin = CGPoint(x: rect.midX - textSize.width / 2,
                             y: rect.minY - 2 * scale - textSize.height)
        withAppKitContext(context) {
            attributed.draw(with: CGRect(origin: origin, size: textSize),
                            options: [.usesLineFragmentOrigin])
        }
    }

    // MARK: - Typed text

    /// Text boxes sit at a fixed origin on the canvas.
    private static func drawTextBoxes(_ textObjects: [TextObject],
                                      in context: CGContext,
                                      geometry: PageGeometry) {
        guard !textObjects.isEmpty else { return }

        withAppKitContext(context) {
            for textObj in textObjects {
                guard let position = textObj.position else { continue }
                let attributed = attributedString(for: textObj, scale: geometry.scale)
                guard attributed.length > 0 else { continue }

                let origin = geometry.project(position)
                let boxWidth = (textObj.boxSize?.width ?? 0) * geometry.scale
                let width = boxWidth > 1 ? boxWidth : geometry.exportSize.width - origin.x - 12
                let height = attributed.boundingRect(
                    with: CGSize(width: width, height: .greatestFiniteMagnitude),
                    options: [.usesLineFragmentOrigin, .usesFontLeading]
                ).height

                // project() returns the box's TOP edge; NSAttributedString draws downward from
                // the top of its rect, so the rect origin sits a full height below it.
                attributed.draw(with: CGRect(x: origin.x, y: origin.y - height, width: width, height: height),
                                options: [.usesLineFragmentOrigin, .usesFontLeading])
            }
        }
    }

    /// Flow text is laid out once down the whole canvas; each line lands on whichever
    /// page its document-space Y falls in.
    private static func drawFlowText(_ lines: [FlowTextLayout.Line],
                                     in context: CGContext,
                                     geometry: PageGeometry) {
        let onThisPage = lines.filter { geometry.contains(documentY: $0.documentY) }
        guard !onThisPage.isEmpty else { return }

        withAppKitContext(context) {
            for line in onThisPage {
                let scaled = scale(line.text, by: geometry.scale)
                guard scaled.length > 0 else { continue }
                // The column is a page property, so x and width are export points directly —
                // only the line's Y comes from the document canvas.
                let x = FlowTextLayout.Export.leftMargin
                let width = FlowTextLayout.Export.columnWidth(pageWidth: geometry.exportSize.width)
                let y = geometry.project(CGPoint(x: 0, y: line.documentY)).y
                let height = line.height * geometry.scale
                scaled.draw(with: CGRect(x: x, y: y - height, width: width, height: height),
                            options: [.usesLineFragmentOrigin, .usesFontLeading])
            }
        }
    }

    /// `NSAttributedString.draw` needs an AppKit context to draw into. The PDF context is
    /// unflipped (origin bottom-left), which is what the geometry already projects into.
    private static func withAppKitContext(_ context: CGContext, _ body: () -> Void) {
        let previous = NSGraphicsContext.current
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        context.saveGState()
        body()
        context.restoreGState()
        NSGraphicsContext.current = previous
    }

    /// Build the drawable string for a text box, scaling document-space fonts to the page.
    private static func attributedString(for textObj: TextObject, scale: CGFloat) -> NSAttributedString {
        let result = NSMutableAttributedString()
        for run in textObj.runs where !run.text.isEmpty {
            // The run's own style wins; the box caption style is only a fallback for runs
            // that recorded none. The caption font is NOT the content font — rendering it
            // over a real run font mis-sizes every line and drifts content off the page.
            let font = run.font ?? textObj.boxFont ?? TextFont(name: "Helvetica", size: 12)
            let size = font.size * scale
            let color = run.color ?? textObj.boxColor ?? CGColor(red: 0, green: 0, blue: 0, alpha: 1)
            let attributes: [NSAttributedString.Key: Any] = [
                .font: NSFont(name: font.name, size: size) ?? NSFont.systemFont(ofSize: size),
                .foregroundColor: NSColor(cgColor: color) ?? .black
            ]
            result.append(NSAttributedString(string: run.text, attributes: attributes))
        }
        return result
    }

    private static func scale(_ string: NSAttributedString, by scale: CGFloat) -> NSAttributedString {
        let result = NSMutableAttributedString(attributedString: string)
        result.enumerateAttribute(.font, in: NSRange(location: 0, length: result.length)) { value, range, _ in
            guard let font = value as? NSFont else { return }
            let scaled = NSFont(descriptor: font.fontDescriptor, size: font.pointSize * scale)
                ?? NSFont.systemFont(ofSize: font.pointSize * scale)
            result.addAttribute(.font, value: scaled, range: range)
        }
        return result
    }
}
