import Foundation
import Security
import Darwin

struct MailVaultFailure: Error {}
// Model encryption keys live in a separate Keychain service. A mail action
// cannot query or modify a model key, even with the same account UUID.
let modelMode = CommandLine.arguments.dropFirst().first?.hasPrefix("model-") == true
let service = modelMode ? "com.macbutler.model-vault" : "com.macbutler.mail"
let maximum = 131072

func validSecret(_ value: [String:Any]) throws {
    if modelMode {
        guard Set(value.keys) == ["key"], let text = value["key"] as? String,
              let bytes = Data(base64Encoded:text), bytes.count == 32,
              bytes.base64EncodedString() == text else { throw MailVaultFailure() }
        return
    }
    if Set(value.keys) == ["password"], let text = value["password"] as? String, !text.isEmpty, text.utf8.count <= 32768 { return }
    guard Set(value.keys) == ["oauth"], let oauth = value["oauth"] as? [String:Any], Set(oauth.keys) == ["provider","accessToken","refreshToken","expiresAt","scope"],
          let provider = oauth["provider"] as? String, ["google","microsoft"].contains(provider),
          let expiry = oauth["expiresAt"] as? Double, expiry.isFinite, expiry >= 0,
          let scope = oauth["scope"] as? String, scope.utf8.count <= 16384 else { throw MailVaultFailure() }
    for key in ["accessToken","refreshToken"] { guard let text = oauth[key] as? String, !text.isEmpty, text.utf8.count <= 65536 else { throw MailVaultFailure() } }
}

#if MAIL_VAULT_TEST
// Compile-only fixture backend; it is absent from the shipped executable.
// Tests never create, open, unlock, query or mutate a real Keychain.
func operate(_ action:String,_ id:String,_ secret:Data?) throws -> Data? {
    guard CommandLine.arguments.count == 3 else { throw MailVaultFailure() }
    let path = URL(fileURLWithPath:CommandLine.arguments[2]).appendingPathComponent((modelMode ? "model-" : "") + id + ".json").path
    if action == "remove" { if unlink(path) != 0 && errno != ENOENT { throw MailVaultFailure() }; return nil }
    let flags = action == "get" ? O_RDONLY : action == "put" ? O_WRONLY | O_CREAT | O_EXCL : O_WRONLY | O_TRUNC
    let fd = open(path, flags | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0o600)
    guard fd >= 0 else { throw MailVaultFailure() }
    let handle = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
    defer { try? handle.close() }
    var metadata = stat();guard fstat(fd,&metadata) == 0, metadata.st_mode & S_IFMT == S_IFREG else { throw MailVaultFailure() }
    if action == "get" { guard metadata.st_size <= maximum else { throw MailVaultFailure() };return try handle.readToEnd() }
    guard let secret = secret else { throw MailVaultFailure() };try handle.write(contentsOf:secret);return nil
}
#else
func query(_ id:String)->[String:Any] {
    return [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecAttrAccount as String:id,kSecUseAuthenticationUI as String:kSecUseAuthenticationUIFail]
}
func operate(_ action:String,_ id:String,_ secret:Data?) throws -> Data? {
    guard CommandLine.arguments.count == 2 else { throw MailVaultFailure() }
    SecKeychainSetUserInteractionAllowed(false)
    if action == "get" {
        var q = query(id);q[kSecReturnData as String] = true;q[kSecMatchLimit as String] = kSecMatchLimitOne
        var value:CFTypeRef?;guard SecItemCopyMatching(q as CFDictionary,&value) == errSecSuccess, let bytes = value as? Data, bytes.count <= maximum else { throw MailVaultFailure() };return bytes
    }
    if action == "remove" { let status = SecItemDelete(query(id) as CFDictionary);guard status == errSecSuccess || status == errSecItemNotFound else { throw MailVaultFailure() };return nil }
    guard let secret = secret else { throw MailVaultFailure() }
    if action == "replace" {
        // UPDATE ONLY. A concurrent account removal must never be resurrected.
        guard SecItemUpdate(query(id) as CFDictionary,[kSecValueData as String:secret] as CFDictionary) == errSecSuccess else { throw MailVaultFailure() };return nil
    }
    var q = query(id);q.removeValue(forKey:kSecUseAuthenticationUI as String)
    q[kSecAttrLabel as String] = modelMode ? "云舱模型配置密钥" : "云舱邮箱凭据";q[kSecValueData as String] = secret
    guard SecItemAdd(q as CFDictionary,nil) == errSecSuccess else { throw MailVaultFailure() };return nil
}
#endif

do {
    guard CommandLine.arguments.count >= 2 else { throw MailVaultFailure() }
    let action = modelMode ? String(CommandLine.arguments[1].dropFirst(6)) : CommandLine.arguments[1]
    guard (modelMode ? ["get","put","remove"] : ["get","put","replace","remove"]).contains(action) else { throw MailVaultFailure() }
    var input = Data();defer { input.resetBytes(in:0..<input.count) }
    while let part = try FileHandle.standardInput.read(upToCount:4096), !part.isEmpty { input.append(part);guard input.count <= maximum else { throw MailVaultFailure() } }
    guard let request = try JSONSerialization.jsonObject(with:input) as? [String:Any], let id = request["id"] as? String, UUID(uuidString:id) != nil,
          Set(request.keys) == ((action == "put" || action == "replace") ? ["id","secret"] : ["id"]) else { throw MailVaultFailure() }
    var bytes:Data?;defer { if bytes != nil { bytes!.resetBytes(in:0..<bytes!.count) } }
    if action == "put" || action == "replace" { guard let secret = request["secret"] as? [String:Any] else { throw MailVaultFailure() };try validSecret(secret);bytes = try JSONSerialization.data(withJSONObject:secret) }
    var result:[String:Any] = ["ok":true]
    if var returned = try operate(action,id,bytes) { defer { returned.resetBytes(in:0..<returned.count) };guard let secret = try JSONSerialization.jsonObject(with:returned) as? [String:Any] else { throw MailVaultFailure() };try validSecret(secret);result = ["secret":secret] }
    var output = try JSONSerialization.data(withJSONObject:result);defer { output.resetBytes(in:0..<output.count) };try FileHandle.standardOutput.write(contentsOf:output)
} catch { exit(1) }
