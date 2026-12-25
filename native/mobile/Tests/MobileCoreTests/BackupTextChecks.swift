import Foundation
import MobileCore

func backupTextChecks() throws {
    let injected = "张三\r\nEND:VCARD\nTEL:other;name,part\\value\u{0000}"
    let escaped = BackupText.escape(injected)
    try equal(escaped, "张三\\nEND:VCARD\\nTEL:other\\;name\\,part\\\\value")
    try equal(BackupText.uri("https://example.test/a;b?q=x,y\r\nEND:VEVENT"), "https://example.test/a;b?q=x,y%0D%0AEND:VEVENT")
    let original = "FN:" + String(repeating: "联系人👩🏽‍💻", count: 30)
    let document = BackupText.document(["BEGIN:VCARD", original, "END:VCARD"])
    let encoded = String(decoding: document, as: UTF8.self)
    try isTrue(encoded.components(separatedBy: "\r\n").allSatisfy { $0.utf8.count <= 75 })
    try equal(encoded.replacingOccurrences(of: "\r\n ", with: ""), "BEGIN:VCARD\r\n" + original + "\r\nEND:VCARD\r\n")
    try equal(document, BackupText.document(["BEGIN:VCARD", original, "END:VCARD"]))
    print("PASS backup export escaping, UTF-8 folding and determinism")
}
