import Foundation
import CoreGraphics
import PDFKit

/// A note, parsed into pages laid out on its document canvas.
struct ParsedNote {
    let pages: [NotePage]
    let images: [ImageObject]
    /// Typed text that flows down the canvas rather than sitting at a fixed origin.
    let flowText: [TextObject]
    /// `flowText`, laid out across the pages.
    let flowLines: [FlowTextLayout.Line]
    let paper: Paper
    let canvasWidth: CGFloat
}

/// Parser for Notability Session.plist files
class SessionParser {
    enum SessionError: Error {
        case invalidStructure
        case missingRichText
        case noPDFsFound
    }

    /// Parse Session.plist from a .nbn bundle
    static func parse(_ nbnPath: URL) throws -> ParsedNote {
        let sessionPath = nbnPath.appendingPathComponent("Session.plist")

        // Load the plist to get $objects array
        let plist = try PlistParser.parse(sessionPath)

        // Parse and fully resolve the keyed archive
        let archive = try PlistParser.resolveKeyedArchive(plist)

        // Extract root object
        guard let root = PlistParser.extractRoot(from: archive) else {
            throw SessionError.invalidStructure
        }

        guard let rootDict = root as? [String: Any] else {
            throw SessionError.invalidStructure
        }

        // Extract richText object (contains the actual note content)
        guard let richText = rootDict["richText"] as? [String: Any] else {
            throw SessionError.missingRichText
        }

        // Check for newer format with paper layout model
        var pageLayoutSource: [String: Any] = richText
        let paperModel = rootDict["NBNoteTakingSessionDocumentPaperLayoutModelKey"] as? [String: Any]
        if let paperModel, paperModel["pageLayoutArray"] != nil {
            pageLayoutSource = paperModel
        }

        let paper = parsePaper(from: paperModel)
        let canvasWidth = parseCanvasWidth(from: richText)

        // All typed text, in document coordinates.
        var textObjects = TextParser.parseText(from: richText)
        textObjects.append(contentsOf: parseTextBoxes(from: richText))

        let images = try parseImages(from: richText, nbnPath: nbnPath)
        let strokes = parseHandwriting(from: richText)

        let positionedText = textObjects.filter { $0.position != nil }
        let flowText = textObjects.filter { $0.position == nil }

        // The pages backed by an imported PDF are fixed, so lay them out first: flow text
        // needs to know where the page breaks and the images are before it can be placed.
        let entries = try parseLayout(pageLayoutSource: pageLayoutSource, richText: richText, nbnPath: nbnPath)
        var sized = entries.map { entry in
            CanvasLayout.pageSize(source: sourcePageSize(entry), version: entry.version, paper: paper)
        }

        let native = paper.nativePageSize
        let nativeDocHeight = native.height / (native.width / canvasWidth)
        let baseBands = CanvasLayout.bands(pageSizes: sized, canvasWidth: canvasWidth)
            .map { (top: $0.docTop, height: $0.docHeight) }

        let flowLines = FlowTextLayout.lay(
            out: flowText,
            pageWidth: paper.portraitWidth,
            pageScale: paper.portraitWidth / canvasWidth,
            pagination: .init(bands: baseBands, trailingHeight: nativeDocHeight),
            obstacles: images.map { .init(top: $0.bounds.minY, bottom: $0.bounds.maxY) }
        )

        // Extend the note with blank paper for anything that runs past the last PDF page.
        let extent = max(documentExtent(strokes: strokes, text: positionedText, images: images),
                         flowLines.last.map { $0.documentY + $0.height } ?? 0)
        var covered = baseBands.last.map { $0.top + $0.height } ?? 0
        while covered < extent, nativeDocHeight > 0, sized.count < 500 {
            sized.append((size: native, scale: 1, origin: .zero))
            covered += nativeDocHeight
        }
        if sized.isEmpty {
            sized.append((size: native, scale: 1, origin: .zero))   // an empty note is still one blank page
        }

        var pages = buildPages(entries: entries, sized: sized, canvasWidth: canvasWidth)
        assign(strokes: strokes, text: positionedText, to: &pages)

        return ParsedNote(pages: pages, images: images, flowText: flowText, flowLines: flowLines,
                          paper: paper, canvasWidth: canvasWidth)
    }

    // Butler: never resolve a note-supplied resource outside its isolated bundle.
    private static func safeResource(_ root: URL, _ relative: String) throws -> URL {
        let parts = relative.split(separator: "/", omittingEmptySubsequences: false)
        guard !relative.hasPrefix("/"), !relative.contains("\\"), !parts.contains(".."), !parts.contains("."),
              parts.allSatisfy({ !$0.isEmpty }) else { throw SessionError.invalidStructure }
        let base = root.resolvingSymlinksInPath().standardizedFileURL
        let path = base.appendingPathComponent(relative).resolvingSymlinksInPath().standardizedFileURL
        guard path.path.hasPrefix(base.path + "/"), FileManager.default.fileExists(atPath: path.path) else {
            throw SessionError.invalidStructure
        }
        return path
    }

    // MARK: - Canvas

    /// Paper size drives the exported page dimensions. Notes with no paper attributes are Letter.
    private static func parsePaper(from paperModel: [String: Any]?) -> Paper {
        let attributes = paperModel?["documentPaperAttributes"] as? [String: Any]
        return Paper(paperSize: attributes?["paperSize"] as? String)
    }

    /// Width of the document canvas, in document coordinates.
    ///
    /// `reflowState` is authoritative: where a note also carries a `lockedWidth:<W>` in
    /// `paperSizingBehavior`, the two agree in every note in the library. Notes without it
    /// fall back to a width guessed from the format version.
    private static func parseCanvasWidth(from richText: [String: Any]) -> CGFloat {
        if let reflow = richText["reflowState"] as? [String: Any],
           let width = reflow["pageWidthInDocumentCoordsKey"] as? Double,
           width > 0 {
            return CGFloat(width)
        }
        return CanvasLayout.legacyCanvasWidth(formatVersion: richText["formatVersion"] as? Int)
    }

    // MARK: - Pages

    /// One entry of the page layout: the source PDF page behind it, if any.
    private struct LayoutEntry {
        let pdfPath: URL?
        let pdfPageNumber: Int?
        let version: Int?
        let documentPageNumber: Int
        let isOriginal: Bool
    }

    /// Pair each page's layout entry (trailing pages have none — they are blank paper)
    /// with its band of the canvas.
    private static func buildPages(entries: [LayoutEntry],
                                   sized: [(size: CGSize, scale: CGFloat, origin: CGPoint)],
                                   canvasWidth: CGFloat) -> [NotePage] {
        let geometries = CanvasLayout.bands(pageSizes: sized, canvasWidth: canvasWidth)

        return geometries.enumerated().map { index, geometry in
            let entry = index < entries.count ? entries[index] : nil
            return NotePage(
                pdfPath: entry?.pdfPath,
                pdfPageNumber: entry?.pdfPageNumber,
                documentPageNumber: index + 1,
                strokes: [],
                textObjects: [],
                isOriginalPage: entry?.isOriginal ?? false,
                geometry: geometry
            )
        }
    }

    /// Read `pageLayoutArray`, tolerating both the modern and legacy encodings.
    ///
    /// A native page is an entry with no PDF file reference. Notability marks these with
    /// `kPageLayoutPDFPageNumberKey == Int.max`, which casts to `Int` perfectly happily —
    /// so the page number alone cannot be used to detect one.
    private static func parseLayout(
        pageLayoutSource: [String: Any],
        richText: [String: Any],
        nbnPath: URL
    ) throws -> [LayoutEntry] {
        let pageLayout = extractArray(from: pageLayoutSource["pageLayoutArray"])
        guard !pageLayout.isEmpty else { return [] }

        // filename -> PDFFile.version, which decides how the page is scaled.
        var versions: [String: Int] = [:]
        for pdfFile in extractArray(from: richText["pdfFiles"]) {
            if let name = pdfFile["pdfFileName"] as? String {
                versions[name] = pdfFile["version"] as? Int
            }
        }

        var entries: [LayoutEntry] = []

        for (index, pageDictRaw) in pageLayout.enumerated() {
            let pageDict = Self.convertNSDictionary(pageDictRaw)
            let docPageNum = (pageDict["kPageLayoutDocumentPageNumberKey"] as? Int) ?? (index + 1)

            var filename: String? = pageDict["kPageLayoutPDFFileNameKey"] as? String
            if filename == nil,
               let pdfFileDict = pageDict["kPageLayoutPDFFileKey"] as? [String: Any] {
                filename = pdfFileDict["pdfFileName"] as? String
            }

            let pdfPageNum = pageDict["kPageLayoutPDFPageNumberKey"] as? Int
            let isNative = filename == nil || pdfPageNum == nil || pdfPageNum! > 1_000_000

            entries.append(LayoutEntry(
                pdfPath: isNative ? nil : try safeResource(nbnPath, "PDFs/" + filename!),
                pdfPageNumber: isNative ? nil : pdfPageNum,
                version: filename.flatMap { versions[$0] ?? nil },
                documentPageNumber: docPageNum,
                isOriginal: (pageDict["kPageLayoutPDFIsOriginalPageKey"] as? Bool) ?? true
            ))
        }

        return entries.sorted { $0.documentPageNumber < $1.documentPageNumber }
    }

    private static func sourcePageSize(_ entry: LayoutEntry) -> CGSize? {
        guard let path = entry.pdfPath, let number = entry.pdfPageNumber,
              let document = PDFDocumentCache.document(at: path),
              let page = document.page(at: number - 1) else {
            return nil
        }
        return page.bounds(for: .mediaBox).size
    }


    /// How far ink, text boxes and images reach down the document canvas.
    private static func documentExtent(strokes: [HandwritingStroke],
                                       text: [TextObject],
                                       images: [ImageObject]) -> CGFloat {
        var extent: CGFloat = 0
        for stroke in strokes {
            for point in stroke.points { extent = max(extent, point.y) }
        }
        for object in text {
            guard let position = object.position else { continue }
            extent = max(extent, position.y + (object.boxSize?.height ?? 0))
        }
        for image in images {
            extent = max(extent, image.bounds.maxY)
        }
        return extent
    }

    /// Drop each stroke and text box onto the page whose document band contains it.
    /// A stroke is placed by its first point, so a stroke crossing a page boundary stays whole.
    private static func assign(strokes: [HandwritingStroke], text: [TextObject], to pages: inout [NotePage]) {
        guard !pages.isEmpty else { return }

        func pageIndex(forDocumentY y: CGFloat) -> Int {
            if let index = pages.firstIndex(where: { $0.geometry.contains(documentY: y) }) {
                return index
            }
            // Content past the last band (or above the first) clamps to the nearest page
            // rather than being dropped.
            return y < pages[0].geometry.docTop ? 0 : pages.count - 1
        }

        for stroke in strokes {
            guard let anchor = stroke.points.first else { continue }
            pages[pageIndex(forDocumentY: anchor.y)].strokes.append(stroke)
        }
        for object in text {
            guard let position = object.position else { continue }
            pages[pageIndex(forDocumentY: position.y)].textObjects.append(object)
        }
    }

    // MARK: - Handwriting Parsing

    /// Parse handwriting strokes from richText.
    ///
    /// Strokes are stored in a single spatial hash covering the whole note, in document
    /// coordinates. They carry no page association — the page each belongs to follows from
    /// where its Y falls in the canvas (see `assign(strokes:text:to:)`).
    private static func parseHandwriting(from richText: [String: Any]) -> [HandwritingStroke] {
        guard let overlay = richText["Handwriting Overlay"] as? [String: Any],
              let spatialHash = overlay["SpatialHash"] as? [String: Any] else {
            return []
        }

        // numcurves arrives as Int or NSNumber depending on the archive vintage.
        let numCurves: Int
        if let intValue = spatialHash["numcurves"] as? Int {
            numCurves = intValue
        } else if let numValue = spatialHash["numcurves"] as? NSNumber {
            numCurves = numValue.intValue
        } else {
            return []
        }

        guard numCurves > 0,
              let pointsData = spatialHash["curvespoints"] as? Data,
              let numPointsData = spatialHash["curvesnumpoints"] as? Data,
              let colorsData = spatialHash["curvescolors"] as? Data,
              let widthsData = spatialHash["curveswidth"] as? Data else {
            return []
        }

        // curvesstyles is absent in older formats - default to pen.
        let stylesData = spatialHash["curvesstyles"] as? Data
        let styles = stylesData.map { BinaryDecoder.decodeStrokeStyles(from: $0) }
            ?? Array(repeating: .pen, count: numCurves)

        return BinaryDecoder.buildStrokes(
            allPoints: BinaryDecoder.decodePoints(from: pointsData),
            pointCounts: BinaryDecoder.decodeInt32Array(from: numPointsData),
            colors: BinaryDecoder.decodeColors(from: colorsData, strokeCount: numCurves),
            widths: BinaryDecoder.decodeFloatArray(from: widthsData),
            styles: styles
        )
    }

    // MARK: - Image Parsing

    /// Parse image objects from richText
    private static func parseImages(from richText: [String: Any], nbnPath: URL) throws -> [ImageObject] {
        let mediaObjects = extractArray(from: richText["mediaObjects"])

        guard !mediaObjects.isEmpty else {
            return []
        }

        var images: [ImageObject] = []

        for mediaObj in mediaObjects {
            guard let relativePath = imageRelativePath(in: mediaObj) else {
                continue
            }

            // Extract positioning info
            let docPageNum = (mediaObj["charIdx"] as? Int) ?? 1 // Default to page 1
            let zIndex = (mediaObj["zIndex"] as? Int) ?? 0

            // Parse bounds from documentOrigin and unscaledContentSize
            var bounds = CGRect.zero
            if let originStr = mediaObj["documentOrigin"] as? String,
               let sizeStr = mediaObj["unscaledContentSize"] as? String {
                let origin = parsePoint(from: originStr)
                let size = parseSize(from: sizeStr)
                bounds = CGRect(origin: origin, size: size)
            }

            let unscaledSize = parseSize(from: mediaObj["unscaledContentSize"] as? String ?? "{0, 0}")

            // A photo's caption is real note content (observed in the wild: date labels
            // under photos that exist ONLY as captions). "$null" is the archiver's nil.
            let rawCaption = mediaObj["captionFieldText"] as? String
            let caption = (rawCaption == "$null" || rawCaption?.isEmpty == true) ? nil : rawCaption

            var captionFont: TextFont? = nil
            if let name = mediaObj["captionFontName"] as? String {
                let size = (mediaObj["captionFontSize"] as? Double) ?? 12
                captionFont = TextFont(name: name, size: CGFloat(size))
            }
            let captionColor = parseRGBA(mediaObj["captionFontColorCrossPlatform"] as? String)

            let imagePath = try safeResource(nbnPath, relativePath)

            let image = ImageObject(
                relativePath: relativePath,
                path: imagePath,
                bounds: bounds,
                documentPageNumber: docPageNum,
                zIndex: zIndex,
                caption: caption,
                captionFont: captionFont,
                captionColor: captionColor,
                unscaledSize: unscaledSize
            )
            images.append(image)
        }

        return images
    }

    /// Path to a media object's image file, if it has one.
    ///
    /// Notability writes the reference two ways. Most image objects carry a
    /// `contentSnapshot`; some instead wrap the image in a `figure`, and reading only the
    /// first kind drops those images from the note entirely.
    private static func imageRelativePath(in mediaObj: [String: Any]) -> String? {
        func path(of snapshot: Any?) -> String? {
            guard let snapshot = snapshot as? [String: Any],
                  let relativePath = snapshot["relativePath"] as? String,
                  relativePath.hasPrefix("Images/") else {
                return nil
            }
            // Notability flags an image whose file it has lost.
            if let missing = snapshot["imageIsMissing"] as? Bool, missing { return nil }
            return relativePath
        }

        if let direct = path(of: mediaObj["contentSnapshot"]) {
            return direct
        }

        guard let figure = mediaObj["figure"] as? [String: Any],
              let background = figure["FigureBackgroundObjectKey"] as? [String: Any] else {
            return nil
        }
        return path(of: background["kImageObjectSnapshotKey"])
    }

    // MARK: - Text Box Parsing

    /// Parse text box objects (TextBlockMediaObject) from richText mediaObjects
    private static func parseTextBoxes(from richText: [String: Any]) -> [TextObject] {
        let mediaObjects = extractArray(from: richText["mediaObjects"])
        guard !mediaObjects.isEmpty else { return [] }

        var textBoxes: [TextObject] = []

        for mediaObj in mediaObjects {
            // A text box is a media object carrying a textStore.
            guard let textStore = mediaObj["textStore"] as? [String: Any] else {
                continue
            }

            // Extract mediaObject-level metadata
            let unscaledSizeStr = mediaObj["unscaledContentSize"] as? String
            let unscaledSize = unscaledSizeStr.map { parseSize(from: $0) }

            let captionFontName = mediaObj["captionFontName"] as? String
            let captionFontSize = mediaObj["captionFontSize"] as? Double
            let captionFontColorStr = mediaObj["captionFontColorCrossPlatform"] as? String

            // Parse caption font
            var boxFont: TextFont? = nil
            if let name = captionFontName, let size = captionFontSize {
                boxFont = TextFont(name: name, size: CGFloat(size))
            }

            // Parse caption color (comma-separated RGBA)
            let boxColor = parseRGBA(captionFontColorStr)

            // Parse the text from the textStore (it's a richText object)
            var boxTextObjects = TextParser.parseText(from: textStore)

            // documentOrigin places the box on the document canvas (top-left origin, Y down).
            if let originStr = mediaObj["documentOrigin"] as? String {
                let origin = parsePoint(from: originStr)

                // Update position and box metadata for all text objects from this box
                for i in 0..<boxTextObjects.count {
                    let textObj = boxTextObjects[i]
                    // Create new TextObject with the position and box metadata
                    let updatedObj = TextObject(
                        runs: textObj.runs,
                        documentPageNumber: textObj.documentPageNumber,
                        position: origin,
                        boxFont: boxFont,
                        boxColor: boxColor,
                        boxSize: unscaledSize
                    )
                    boxTextObjects[i] = updatedObj
                }
            }

            textBoxes.append(contentsOf: boxTextObjects)
        }

        return textBoxes
    }

    // MARK: - Helper Methods

    /// Extract array from NSArray wrapper or direct array
    /// NSKeyed archives wrap arrays in: {"NS.objects": [...], "$class": ...} (new format)
    /// or {"NS.object.0": ..., "NS.object.1": ..., "$class": ...} (old format)
    private static func extractArray(from value: Any?) -> [[String: Any]] {
        guard let value = value else {
            return []
        }

        // Try direct array first
        if let array = value as? [[String: Any]] {
            return array
        }

        // Try NSArray wrapper format
        if let dict = value as? [String: Any] {
            // Modern format: NS.objects array
            if let objects = dict["NS.objects"] as? [[String: Any]] {
                return objects.map { convertNSDictionary($0) }
            }

            if let objects = dict["NS.objects"] as? [Any] {
                let dicts = objects.compactMap { $0 as? [String: Any] }
                return dicts.map { convertNSDictionary($0) }
            }

            // Single object case
            if let singleObject = dict["NS.objects"] as? [String: Any] {
                return [convertNSDictionary(singleObject)]
            }

            // Old format: NS.object.0, NS.object.1, NS.object.2, ...
            var result: [[String: Any]] = []
            var index = 0
            while let object = dict["NS.object.\(index)"] as? [String: Any] {
                result.append(convertNSDictionary(object))
                index += 1
            }
            if !result.isEmpty {
                return result
            }
        }

        return []
    }

    /// Convert NSDictionary format to regular Swift dictionary
    /// Modern format: {"NS.keys": [...], "NS.objects": [...], "$class": ...}
    /// Old format: {"NS.key.0": ..., "NS.key.1": ..., "NS.object.0": ..., "NS.object.1": ..., "$class": ...}
    ///
    /// IMPORTANT: NS.keys and NS.objects are already resolved by the UIDResolver.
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

    /// Parse a comma-separated RGBA string ("r,g,b,a") into a color, nil if absent/malformed
    private static func parseRGBA(_ string: String?) -> CGColor? {
        guard let string else { return nil }
        let components = string.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) ?? 0.0 }
        guard components.count >= 4 else { return nil }
        return CGColor(red: CGFloat(components[0]), green: CGFloat(components[1]),
                       blue: CGFloat(components[2]), alpha: CGFloat(components[3]))
    }

    /// Parse CGPoint from string format "{x, y}"
    private static func parsePoint(from string: String) -> CGPoint {
        let cleaned = string.trimmingCharacters(in: CharacterSet(charactersIn: "{}"))
        let components = cleaned.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }

        guard components.count == 2,
              let x = Double(components[0]),
              let y = Double(components[1]) else {
            return .zero
        }

        return CGPoint(x: x, y: y)
    }

    /// Parse CGSize from string format "{width, height}"
    private static func parseSize(from string: String) -> CGSize {
        let cleaned = string.trimmingCharacters(in: CharacterSet(charactersIn: "{}"))
        let components = cleaned.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }

        guard components.count == 2,
              let width = Double(components[0]),
              let height = Double(components[1]) else {
            return .zero
        }

        return CGSize(width: width, height: height)
    }
}
