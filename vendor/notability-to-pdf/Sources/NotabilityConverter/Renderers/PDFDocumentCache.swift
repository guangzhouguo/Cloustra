import Foundation
import PDFKit

/// Opens each source PDF once per process.
///
/// The parser needs every page's media box and the renderer needs every page's content,
/// so without this a note re-opens its source PDF twice per page — 374 opens for a
/// 187-page note, each of which re-parses the whole file.
enum PDFDocumentCache {
    private static var documents: [URL: PDFDocument?] = [:]
    private static let lock = NSLock()

    static func document(at url: URL) -> PDFDocument? {
        lock.lock()
        defer { lock.unlock() }
        if let cached = documents[url] { return cached }
        let document = PDFDocument(url: url)
        documents[url] = document
        return document
    }

    /// Release the cached documents. Call between notes in a batch run so a long note's
    /// source PDFs do not stay resident for the rest of the batch.
    static func removeAll() {
        lock.lock()
        defer { lock.unlock() }
        documents.removeAll()
    }
}
