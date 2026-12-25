#if os(iOS)
import Foundation
import Security
import SQLite3

enum NativeSyncFailure: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let value) = self { return value }; return mobileText("同步未完成", "Sync incomplete") }
}
struct NativeSyncCredentials: Codable { var cookie: String; var csrf: String }
struct NativeSyncRemoteFile: Codable {
    var id: String; var path: String; var revision: Int; var sha256: String; var size: Int64; var kind: String
    func validate() throws {
        guard UUID(uuidString: id) != nil, revision > 0, size >= 0, size <= 4 * 1024 * 1024 * 1024 else { throw NativeSyncFailure.message(mobileText("主机返回了无效文件登记", "The Host returned invalid file registration")) }
        try nativeSyncPath(path)
        guard kind == "folder" || sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw NativeSyncFailure.message("文件校验值无效") }
    }
}
struct NativeSyncManifest: Codable {
    var requestId: String; var fileId: String?; var baseRevision: Int?; var path: String; var size: Int64; var sha256: String; var blocks: [String]
}
struct NativeSyncCommit: Codable { var file: NativeSyncRemoteFile; var conflict: Bool; var conflictId: String? }
struct NativeSyncPrepared: Codable { var uploadId: String; var missing: [Int]; var reusedBytes: Int64; var blockBytes: Int; var result: NativeSyncCommit? }
struct NativeSyncSnapshot: Decodable {
    var generation: Int; var mode: String; var cursor: Int64; var files: [NativeSyncRemoteFile]?; var removedIds:[String]?; var complete: Bool?; var protocolVersion: Int
    enum CodingKeys: String, CodingKey { case generation, mode, cursor, files, removedIds, complete; case protocolVersion = "protocol" }
}
struct NativeSyncBaseline: Codable { var key: String; var path: String; var stamp: String; var hash: String; var remote: NativeSyncRemoteFile }
struct NativeSyncPending: Codable {
    var kind: String; var localKey: String; var localPath: String; var localStamp: String
    var manifest: NativeSyncManifest? = nil; var commitId: String? = nil; var payloadId:String? = nil
    var deleteId: String? = nil; var deleteRevision: Int? = nil; var requestId: String? = nil
}
struct NativeSyncJob: Codable, Identifiable {
    var id = UUID().uuidString.lowercased()
    var deviceId: String; var deviceSecret: String; var name: String; var home: String; var mode: String; var source: String
    var bookmark: Data? = nil; var rootId: String? = nil; var binding = ""; var generation = 0
    var paused = false; var wifiOnly = true; var state = "等待同步"; var lastSyncAt: Date? = nil; var photoCursor = 0
}
func nativeSyncPath(_ path: String) throws {
    let parts = path.components(separatedBy: "/")
    guard !path.isEmpty, path.count <= 2048, parts.count <= 32, parts.allSatisfy({ part in
        !part.isEmpty && part.count <= 180 && !part.hasPrefix(".") && !part.hasSuffix(".") && !part.hasSuffix(" ") && part.rangeOfCharacter(from: CharacterSet(charactersIn: "\\/:<>\"|?*").union(.controlCharacters)) == nil && part.range(of: "^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)", options: [.regularExpression,.caseInsensitive]) == nil
    }) else { throw NativeSyncFailure.message(mobileText("文件路径不能跨平台同步", "The file path cannot be synchronized across platforms")) }
}

/// App-private metadata and resumable receipts. Credentials use device-only
/// Keychain items; neither database nor staging participates in iCloud backup.
final class NativeSyncStore {
    private var db: OpaquePointer?
    let directory: URL
    let staging: URL
    private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    init() throws {
        directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("CloustraFileSync", isDirectory: true)
        staging = directory.appendingPathComponent("staging", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var excluded = URLResourceValues(); excluded.isExcludedFromBackup = true; var own = directory; try own.setResourceValues(excluded)
        guard sqlite3_open_v2(directory.appendingPathComponent("catalog.sqlite").path, &db, SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { throw NativeSyncFailure.message(mobileText("无法打开设备同步状态", "Unable to open the device synchronization status")) }
        try execute("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS entries(job TEXT NOT NULL,key TEXT NOT NULL,remote_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(job,key),UNIQUE(job,remote_id)); CREATE TABLE IF NOT EXISTS pending(job TEXT PRIMARY KEY,data TEXT NOT NULL);")
    }
    deinit { sqlite3_close(db) }
    private func execute(_ sql: String) throws { guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw NativeSyncFailure.message(mobileText("同步状态无法持久保存", "Synchronization status cannot be persisted")) } }
    private func query(_ sql: String, _ values: [String] = []) throws -> [String] {
        var statement: OpaquePointer?; guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { throw NativeSyncFailure.message(mobileText("同步索引不可用", "Synchronized index is unavailable")) }; defer { sqlite3_finalize(statement) }
        for (index,value) in values.enumerated() { sqlite3_bind_text(statement, Int32(index+1), value, -1, transient) }
        var result: [String] = []; var step = sqlite3_step(statement)
        while step == SQLITE_ROW { if let text = sqlite3_column_text(statement, 0) { result.append(String(cString: text)) }; step = sqlite3_step(statement) }
        guard step == SQLITE_DONE else { throw NativeSyncFailure.message(mobileText("同步索引读写未完成", "Synchronization of index read/write is not completed")) }; return result
    }
    private func encoded<T: Encodable>(_ value: T) throws -> String { String(decoding: try JSONEncoder().encode(value), as: UTF8.self) }
    private func decoded<T: Decodable>(_ value: String, _ type: T.Type) throws -> T { try JSONDecoder().decode(type, from: Data(value.utf8)) }
    func jobs() throws -> [NativeSyncJob] { try query("SELECT data FROM jobs").map { try decoded($0, NativeSyncJob.self) } }
    func save(_ job: NativeSyncJob) throws { _ = try query("INSERT OR REPLACE INTO jobs VALUES(?,?)", [job.id, encoded(job)]) }
    func baseline(_ job: String, _ key: String) throws -> NativeSyncBaseline? { try query("SELECT data FROM entries WHERE job=? AND key=?", [job,key]).first.map { try decoded($0, NativeSyncBaseline.self) } }
    func baselines(_ job: String) throws -> [NativeSyncBaseline] { try query("SELECT data FROM entries WHERE job=?", [job]).map { try decoded($0, NativeSyncBaseline.self) } }
    func remember(_ job: String, _ entry: NativeSyncBaseline) throws { _ = try query("INSERT OR REPLACE INTO entries VALUES(?,?,?,?)", [job,entry.key,entry.remote.id,encoded(entry)]) }
    func forget(_ job: String, _ key: String) throws { _ = try query("DELETE FROM entries WHERE job=? AND key=?", [job,key]) }
    func pending(_ job: String) throws -> NativeSyncPending? { try query("SELECT data FROM pending WHERE job=?", [job]).first.map { try decoded($0, NativeSyncPending.self) } }
    func pending(_ job: String, _ value: NativeSyncPending?) throws { if let value { _ = try query("INSERT OR REPLACE INTO pending VALUES(?,?)", [job,encoded(value)]) } else { _ = try query("DELETE FROM pending WHERE job=?", [job]) } }
    func reset(_ job: String, keeping:NativeSyncPending? = nil) throws {try execute("BEGIN IMMEDIATE");do{_ = try query("DELETE FROM entries WHERE job=?", [job]);try pending(job,keeping);try execute("COMMIT")}catch{try? execute("ROLLBACK");throw error}}
    func file(_ id: String) throws -> URL { guard UUID(uuidString: id) != nil else { throw NativeSyncFailure.message(mobileText("暂存编号无效", "Invalid temporary storage number")) }; return staging.appendingPathComponent(id) }
    func credentials(_ id: String) throws -> NativeSyncCredentials {
        var result: CFTypeRef?; let status = SecItemCopyMatching([kSecClass:kSecClassGenericPassword,kSecAttrService:"com.cloustra.file-sync",kSecAttrAccount:id,kSecReturnData:true,kSecMatchLimit:kSecMatchLimitOne] as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { throw NativeSyncFailure.message(mobileText("请重新授权此主机连接", "Please reauthorize this host connection")) }; return try JSONDecoder().decode(NativeSyncCredentials.self, from: data)
    }
    func credentials(_ id: String, _ value: NativeSyncCredentials?) throws {
        let identity: [String:Any] = [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.cloustra.file-sync",kSecAttrAccount as String:id]
        guard let value else { SecItemDelete(identity as CFDictionary); return }
        let attributes: [String:Any] = [kSecValueData as String:try JSONEncoder().encode(value),kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(identity as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound { var item = identity; attributes.forEach { item[$0] = $1 }; guard SecItemAdd(item as CFDictionary,nil) == errSecSuccess else { throw NativeSyncFailure.message(mobileText("无法安全保存同步授权", "Unable to securely save synchronization authorization")) } }
        else if status != errSecSuccess { throw NativeSyncFailure.message(mobileText("无法更新同步授权", "Unable to update synchronization authorization")) }
    }
}
#endif
