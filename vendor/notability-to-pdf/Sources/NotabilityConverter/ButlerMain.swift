import Foundation
import PDFKit
@main
struct ButlerNotability {
    static func main() {
        guard CommandLine.arguments.count == 3 else { exit(2) }
        let input = URL(fileURLWithPath: CommandLine.arguments[1])
        let output = URL(fileURLWithPath: CommandLine.arguments[2])
        do {
            let note = try SessionParser.parse(input)
            guard !note.pages.isEmpty, note.pages.count <= 200 else { throw SessionParser.SessionError.invalidStructure }
            for page in note.pages {
                let size = page.geometry.exportSize
                guard size.width.isFinite, size.height.isFinite, size.width >= 1, size.height >= 1,
                      size.width <= 10000, size.height <= 10000 else { throw SessionParser.SessionError.invalidStructure }
                if let path = page.pdfPath {
                    guard let pdf = PDFDocumentCache.document(at: path), let number = page.pdfPageNumber,
                          number > 0, number <= pdf.pageCount else { throw SessionParser.SessionError.invalidStructure }
                }
            }
            try PDFRenderer.render(note, outputPath: output)
        } catch {
            FileHandle.standardError.write(Data("Notability conversion failed\n".utf8))
            exit(1)
        }
    }
}
