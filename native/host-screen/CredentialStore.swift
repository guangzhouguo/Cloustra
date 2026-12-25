import Foundation
import Security

struct HostScreenCredentialError: Error {}

/// A non-synchronizing macOS login Keychain item. No password read API is
/// exported by the helper: load is used only inside the verified unlock action.
final class HostScreenCredentialStore {
    private let keychain: SecKeychain?
    private let account: String
    private let service = "com.macbutler.host-screen.login-password"
    init(keychain: SecKeychain? = nil, account: String = "\(getuid()):\(NSUserName())") {
        self.keychain = keychain; self.account = account
    }
    private func query() -> [String: Any] {
        var value: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service, kSecAttrAccount as String: account]
        if let keychain = keychain { value[kSecMatchSearchList as String] = [keychain] }
        return value
    }
    func configured() -> Bool {
        var value = query()
        value[kSecReturnAttributes as String] = true
        value[kSecMatchLimit as String] = kSecMatchLimitOne
        value[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
        return SecItemCopyMatching(value as CFDictionary, nil) == errSecSuccess
    }
    func load() throws -> String {
        var value = query()
        value[kSecReturnData as String] = true
        value[kSecMatchLimit as String] = kSecMatchLimitOne
        value[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
        var result: CFTypeRef?
        guard SecItemCopyMatching(value as CFDictionary, &result) == errSecSuccess,
              var bytes = result as? Data else { throw HostScreenCredentialError() }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        guard let secret = String(data: bytes, encoding: .utf8), !secret.isEmpty else { throw HostScreenCredentialError() }
        return secret
    }
    func save(_ password: String) throws {
        guard !password.isEmpty else { throw HostScreenCredentialError() }
        var bytes = Data(password.utf8)
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        let update = SecItemUpdate(query() as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw HostScreenCredentialError() }
        // nil trusts only this calling application, never all applications.
        var access: SecAccess?
        guard SecAccessCreate("管家一键解锁" as CFString, nil, &access) == errSecSuccess, let access = access else { throw HostScreenCredentialError() }
        var value = query()
        value.removeValue(forKey: kSecMatchSearchList as String)
        if let keychain = keychain { value[kSecUseKeychain as String] = keychain }
        value[kSecAttrLabel as String] = "管家主机一键解锁"
        value[kSecAttrAccess as String] = access
        value[kSecValueData as String] = bytes
        guard SecItemAdd(value as CFDictionary, nil) == errSecSuccess else { throw HostScreenCredentialError() }
    }
    func forget() throws {
        let result = SecItemDelete(query() as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw HostScreenCredentialError() }
    }
}
