import Foundation
import NaturalLanguage

// Only text from the current host is supplied on stdin. No network or model downloads.
struct Batch: Decodable { let texts: [String]; let language: String }
let input = try JSONDecoder().decode(Batch.self, from: FileHandle.standardInput.readDataToEndOfFile())
let language: NLLanguage = input.language == "zh" ? .simplifiedChinese : .english
let model = NLEmbedding.sentenceEmbedding(for: language)
let vectors = input.texts.map { model?.vector(for: $0)?.map(Float.init) }
FileHandle.standardOutput.write(try JSONEncoder().encode(vectors))
