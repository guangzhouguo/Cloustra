import Foundation
import Security
import Darwin
struct VaultFailure: Error {}
let service = "com.macbutler.credential-vault"
SecKeychainSetUserInteractionAllowed(false)
var chain: SecKeychain?
#if BUTLER_VAULT_TEST
guard CommandLine.arguments.count == 3 else { exit(90) }
let chainPath = CommandLine.arguments[2]
if CommandLine.arguments[1] == "test-init" {
    let key = "disposable-fixture"
    let status = key.withCString { SecKeychainCreate(chainPath, UInt32(key.utf8.count), $0, false, nil, &chain) }
    exit(status == errSecSuccess ? 0 : 91)
}
guard SecKeychainOpen(chainPath, &chain) == errSecSuccess, let testChain = chain else { exit(92) }
if CommandLine.arguments[1] == "test-lock" { exit(SecKeychainLock(testChain) == errSecSuccess ? 0 : 93) }
if CommandLine.arguments[1] == "test-delete" { exit(SecKeychainDelete(testChain) == errSecSuccess ? 0 : 94) }
#else
guard CommandLine.arguments.count == 2 else { exit(1) }
#endif
func query(_ id: String? = nil) -> [String:Any] {
    var result: [String:Any] = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:service]
    if let id = id { result[kSecAttrAccount as String] = id }
    if let chain = chain { result[kSecMatchSearchList as String] = [chain] }
    return result
}
func text(_ r:[String:Any],_ key:String,_ limit:Int,_ empty:Bool=false) throws -> String {
    guard let v=r[key] as? String, (empty || !v.isEmpty), v.utf8.count<=limit, !v.unicodeScalars.contains(where:{$0.value<32 || $0.value==127}) else { throw VaultFailure() }; return v
}
// JSONSerialization bridges both numbers and booleans through NSNumber.
func jsonBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}
func valid(_ r: [String: Any]) throws {
    let base: Set<String> = ["id", "kind", "name", "purpose", "agentEnabled", "password", "updatedAt"]
    let kind = try text(r, "kind", 3)
    let fields: Set<String> = kind == "ssh" ? ["host", "port", "account"] : ["provider", "resource"]
    guard kind == "ssh" || kind == "api", base.isSubset(of: Set(r.keys)),
          Set(r.keys).isSubset(of: base.union(fields).union(["projectIds", "delegationOnly"])),
          UUID(uuidString: try text(r, "id", 36)) != nil, jsonBool(r["agentEnabled"]) != nil else { throw VaultFailure() }
    _ = try text(r,"name",400); _ = try text(r,"purpose",800,true); _ = try text(r,"password",128); _ = try text(r,"updatedAt",40)
    // Historical local SSH entries predate these two optional scope fields.
    if let delegated = r["delegationOnly"] {
        guard jsonBool(delegated) == true else { throw VaultFailure() }
    }
    if let projects = r["projectIds"] {
        guard let ids = projects as? [String], ids.count <= 32,
              ids.allSatisfy({ UUID(uuidString: $0) != nil }) else { throw VaultFailure() }
    }
    if kind == "ssh" {
        guard jsonBool(r["port"]) == nil, let port = r["port"] as? Int, (1...65535).contains(port) else { throw VaultFailure() }
        let host = try text(r, "host", 253), account = try text(r, "account", 64)
        guard host.range(of: "^[A-Za-z0-9][A-Za-z0-9.:-]*$", options: .regularExpression) != nil,
              account.range(of: "^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$", options: .regularExpression) != nil else { throw VaultFailure() }
    } else {
        let provider = try text(r, "provider", 20)
        guard provider == "github" || provider == "deepseek" else { throw VaultFailure() }
        if provider == "github" || r["resource"] != nil {
            let repo = try text(r, "resource", 200)
            guard repo.range(of: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", options: .regularExpression) != nil,
                  repo.split(separator: "/").allSatisfy({ $0 != "." && $0 != ".." }) else { throw VaultFailure() }
        }
    }
}
func summary(_ r:[String:Any])->[String:Any] { var result=r;result.removeValue(forKey:"password");return result }
func read(_ id:String) throws -> [String:Any] {
    var q=query(id);q[kSecReturnData as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitOne;q[kSecUseAuthenticationUI as String]=kSecUseAuthenticationUIFail
    var value:CFTypeRef?;guard SecItemCopyMatching(q as CFDictionary,&value)==errSecSuccess,var bytes=value as? Data else { throw VaultFailure() };defer{bytes.resetBytes(in:0..<bytes.count)}
    guard let r=try JSONSerialization.jsonObject(with:bytes) as? [String:Any], r["id"] as? String == id else { throw VaultFailure() };try valid(r);return r
}
func list() throws -> [[String:Any]] {
    // Legacy login Keychain cannot combine return-data with match-all. Query
    // account attributes first, then read each item through a single-item query.
    var q=query();q[kSecReturnAttributes as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitAll
    var value:CFTypeRef?;let status=SecItemCopyMatching(q as CFDictionary,&value);if status==errSecItemNotFound{return []}
    guard status==errSecSuccess,let rows=value as? [[String:Any]],rows.count<=100 else {
#if BUTLER_VAULT_TEST
throw NSError(domain:"list",code:Int(status))
#else
throw VaultFailure()
#endif
    }
    return try rows.map { row in guard let id=row[kSecAttrAccount as String] as? String else {throw VaultFailure()};return summary(try read(id)) }.sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
}
func put(_ r:[String:Any]) throws {
    try valid(r)
let id=try text(r,"id",36);var bytes=try JSONSerialization.data(withJSONObject:r);defer{bytes.resetBytes(in:0..<bytes.count)}
    var access:SecAccess?;guard SecAccessCreate("云舱主机凭据" as CFString,nil,&access)==errSecSuccess,let access=access else {throw VaultFailure()}
    let changed=SecItemUpdate(query(id) as CFDictionary,[kSecValueData as String:bytes] as CFDictionary)
    if changed==errSecSuccess{_ = try read(id);return};if changed != errSecItemNotFound {
#if BUTLER_VAULT_TEST
throw NSError(domain:"update",code:Int(changed))
#else
throw VaultFailure()
#endif
}
    guard try list().count<100 else {throw VaultFailure()}
    var q=query(id);q.removeValue(forKey:kSecMatchSearchList as String);if let chain=chain{q[kSecUseKeychain as String]=chain};q[kSecAttrLabel as String]="云舱主机凭据";q[kSecAttrAccess as String]=access;q[kSecValueData as String]=bytes
    let added=SecItemAdd(q as CFDictionary,nil);if added != errSecSuccess {
#if BUTLER_VAULT_TEST
throw NSError(domain:"add",code:Int(added))
#else
throw VaultFailure()
#endif
}
}
// Only this process reads a saved password. Callers receive an action result,
// never a record containing a password, including through the local executable.
func runSSH(_ record: [String: Any], _ command: String) throws -> [String: Any] {
    guard record["kind"] as? String == "ssh", jsonBool(record["agentEnabled"]) == true, !command.isEmpty,
          command.utf8.count <= 32768, !command.contains("\0") else { throw VaultFailure() }
    let password = try text(record, "password", 128)
    let host = try text(record, "host", 253), account = try text(record, "account", 64)
    var temporaryRoot = FileManager.default.temporaryDirectory
#if BUTLER_VAULT_TEST
    temporaryRoot = URL(fileURLWithPath: chainPath).deletingLastPathComponent()
#endif
    let directory = temporaryRoot.appendingPathComponent("butler-ssh-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: directory) }
    let fifo = directory.appendingPathComponent("password.pipe").path
    guard mkfifo(fifo, 0o600) == 0 else { throw VaultFailure() }
    let descriptor = open(fifo, O_RDWR | O_NONBLOCK | O_CLOEXEC)
    guard descriptor >= 0 else { throw VaultFailure() }
    defer { close(descriptor) }
    var bytes = Data((password + "\n").utf8)
    defer { bytes.resetBytes(in: 0..<bytes.count) }
    guard bytes.withUnsafeBytes({ write(descriptor, $0.baseAddress, $0.count) }) == bytes.count else { throw VaultFailure() }
    let askpass = directory.appendingPathComponent("askpass")
    // read consumes one newline-terminated response without waiting for FIFO EOF.
    let script = "#!/bin/sh\ncase \"$1\" in *[Pp]assword*) ;; *) exit 1;; esac\n/bin/mkdir \"$BUTLER_SSH_PRIVATE/used\" 2>/dev/null || exit 1\nIFS= read -r secret < \"$BUTLER_SSH_PRIVATE/password.pipe\" || exit 1\nprintf '%s' \"$secret\"\n"
    try Data(script.utf8).write(to: askpass)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: askpass.path)
    let process = Process(), output = Pipe(), errors = Pipe()
    var executable = "/usr/bin/ssh"
#if BUTLER_VAULT_TEST
    executable = ProcessInfo.processInfo.environment["BUTLER_VAULT_TEST_SSH"] ?? executable
#endif
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = ["-F", "/dev/null", "-T", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=no", "-o", "ConnectTimeout=8", "-o", "ConnectionAttempts=1", "-o", "NumberOfPasswordPrompts=1", "-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "PubkeyAuthentication=no", "-p", String(record["port"] as! Int), "-l", account, "--", host, command]
    process.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":NSHomeDirectory(), "LC_ALL":"C", "DISPLAY":"butler:0", "SSH_ASKPASS":askpass.path, "SSH_ASKPASS_REQUIRE":"force", "BUTLER_SSH_PRIVATE":directory.path]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output; process.standardError = errors
    defer { try? output.fileHandleForReading.close(); try? errors.fileHandleForReading.close() }
    try process.run()
    let outFD = output.fileHandleForReading.fileDescriptor, errFD = errors.fileHandleForReading.fileDescriptor
    _ = fcntl(outFD, F_SETFL, O_NONBLOCK); _ = fcntl(errFD, F_SETFL, O_NONBLOCK)
    var stdout = Data(), stderr = Data(), total = 0, truncated = false, expired = false
    defer { stdout.resetBytes(in: 0..<stdout.count); stderr.resetBytes(in: 0..<stderr.count) }
    func drain(_ fd: Int32, _ target: inout Data) -> Bool {
        var buffer = [UInt8](repeating: 0, count: 4096)
        defer { _ = buffer.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        while true {
            let count = buffer.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if count == 0 { return true }
            if count < 0 { if errno == EINTR { continue }; return errno != EAGAIN }
            total += count
            if total > 65536 { truncated = true; return false }
            target.append(contentsOf: buffer.prefix(count))
        }
    }
    let deadline = Date().addingTimeInterval(20)
    while true {
        let outDone = drain(outFD, &stdout), errDone = drain(errFD, &stderr)
        if !process.isRunning && outDone && errDone { break }
        expired = Date() >= deadline
        if truncated || expired { if process.isRunning { kill(process.processIdentifier, SIGKILL) }; break }
        Thread.sleep(forTimeInterval: 0.01)
    }
    process.waitUntilExit()
    let status = process.terminationStatus
    let uncertain = expired || truncated || process.terminationReason == .uncaughtSignal || status == 255
    let redact: (Data) -> String = { String(decoding: $0, as: UTF8.self).replacingOccurrences(of: password, with: "[密码已隐藏]") }
    return ["ok":status == 0 && !uncertain, "exitCode":status, "stdout":expired || truncated ? "" : redact(stdout), "stderr":expired || truncated ? "SSH 输出或等待超过限制，执行结果未确认。" : redact(stderr), "truncated":truncated, "uncertain":uncertain]
}
// This private serial session accepts no caller-supplied URL, headers or body.
// Do not forward an authorization header on redirects, even within one host.
final class CredentialHTTP: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    let finished = DispatchSemaphore(value: 0)
    var data = Data()
    var response: HTTPURLResponse?
    var failed = false

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        failed = true
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        self.response = response as? HTTPURLResponse
        completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
        guard !failed, data.count + chunk.count <= 65536 else { failed = true; dataTask.cancel(); return }
        data.append(chunk)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if error != nil { failed = true }
        finished.signal()
    }
    deinit { data.resetBytes(in: 0..<data.count) }
}

func redactedBody(_ data: Data, _ password: String) throws -> String {
    // JSON encoders may escape slashes or Unicode. Normalize both the body
    // and the token before replacing, so an echoed header is still redacted.
    if let json = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) {
        let options: JSONSerialization.WritingOptions = [.fragmentsAllowed, .withoutEscapingSlashes]
        let body = try JSONSerialization.data(withJSONObject: json, options: options)
        let quoted = try JSONSerialization.data(withJSONObject: password, options: options)
        let escaped = String(decoding: quoted.dropFirst().dropLast(), as: UTF8.self)
        return String(decoding: body, as: UTF8.self).replacingOccurrences(of: escaped, with: "[凭据已隐藏]")
    }
    return String(decoding: data, as: UTF8.self).replacingOccurrences(of: password, with: "[凭据已隐藏]")
}

func runAPI(_ record: [String: Any], _ operation: String) throws -> [String: Any] {
    guard record["kind"] as? String == "api", jsonBool(record["agentEnabled"]) == true else { throw VaultFailure() }
    let provider = try text(record, "provider", 20), password = try text(record, "password", 128)
    let endpoint: String
    if provider == "github" && operation == "github-issues" {
        endpoint = "https://api.github.com/repos/" + (try text(record, "resource", 200)) + "/issues"
    } else if provider == "deepseek" && operation == "deepseek-models" {
        endpoint = "https://api.deepseek.com/models"
    } else { throw VaultFailure() }
    guard let url = URL(string: endpoint) else { throw VaultFailure() }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.setValue("Bearer " + password, forHTTPHeaderField: "Authorization")
    request.setValue("Cloustra-Credential-Broker", forHTTPHeaderField: "User-Agent")
    request.setValue("application/json", forHTTPHeaderField: "Accept")

    let status: Int, body: String
#if BUTLER_VAULT_TEST
    // A fixture executable cannot open a network connection for this action.
    guard ProcessInfo.processInfo.environment["BUTLER_VAULT_TEST_API"] == "1" else { throw VaultFailure() }
    let fixture = try JSONSerialization.data(withJSONObject: [
        "endpoint": request.url?.absoluteString ?? "", "method": request.httpMethod ?? "",
        "authorization": request.value(forHTTPHeaderField: "Authorization") ?? ""
    ])
    status = 200
    body = try redactedBody(fixture, password)
#else
    let delegate = CredentialHTTP(), config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.timeoutIntervalForRequest = 15
    config.timeoutIntervalForResource = 20
    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let task = session.dataTask(with: request)
    task.resume()
    guard delegate.finished.wait(timeout: .now() + 22) == .success, !delegate.failed,
          let response = delegate.response, response.url == url else { task.cancel(); throw VaultFailure() }
    status = response.statusCode
    body = try redactedBody(delegate.data, password)
#endif
    return ["ok": (200..<300).contains(status), "status": status, "body": body]
}

do {
    var bytes=FileHandle.standardInput.readData(ofLength:32769);defer{bytes.resetBytes(in:0..<bytes.count)}
    guard bytes.count<=32768,let input=try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else{throw VaultFailure()}
    var result:Any
    switch CommandLine.arguments[1] {
    case "list": guard input.isEmpty else{throw VaultFailure()};result=["records":try list()]
    case "remove":
        guard Set(input.keys)==Set(["id"]) else{throw VaultFailure()};let id=try text(input,"id",36);guard UUID(uuidString:id) != nil else{throw VaultFailure()}
        let status=SecItemDelete(query(id) as CFDictionary);guard status==errSecSuccess || status==errSecItemNotFound else{throw VaultFailure()};result=["removed":true]
    case "agent":
        guard Set(input.keys)==Set(["id","agentEnabled"]), let enabled=jsonBool(input["agentEnabled"]) else {throw VaultFailure()}
        let id=try text(input,"id",36);guard UUID(uuidString:id) != nil else{throw VaultFailure()}
        var record=try read(id);record["agentEnabled"]=enabled;record["updatedAt"]=ISO8601DateFormatter().string(from:Date());try put(record);result=["updated":true]
    case "ssh":
        guard Set(input.keys)==Set(["id","command"]), let command=input["command"] as? String else {throw VaultFailure()}
        let id=try text(input,"id",36);guard UUID(uuidString:id) != nil else{throw VaultFailure()}
        result=try runSSH(read(id),command)
    case "api":
        guard Set(input.keys) == Set(["id", "operation"]), let operation = input["operation"] as? String else { throw VaultFailure() }
        let id = try text(input, "id", 36)
        guard UUID(uuidString: id) != nil else { throw VaultFailure() }
        result = try runAPI(read(id), operation)
    case "put": guard Set(input.keys)==Set(["record"]),let r=input["record"] as? [String:Any] else{throw VaultFailure()};try put(r);result=["saved":true]
    default:throw VaultFailure()
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:result))
}catch{
#if BUTLER_VAULT_TEST
let diagnostic=error as NSError;FileHandle.standardError.write(Data("\(diagnostic.domain):\(diagnostic.code)".utf8))
#endif
exit(1)}
