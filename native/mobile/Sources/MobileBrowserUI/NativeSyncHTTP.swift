#if os(iOS)
import Foundation

struct NativeSyncHTTPError: LocalizedError {
    var status: Int
    var errorDescription: String? { status == 401 || status == 403 ? mobileText("主机授权失效，请重新登录", "Host authorization has expired. Please log in again") : mobileText("主机未确认同步（\(status)）", "Host did not confirm synchronization (\(status))") }
}
/// Bounded, redirect-rejecting HTTPS calls. BGProcessingTask supplies execution
/// time; each completed block is durable on the host before the next is sent.
final class NativeSyncHTTP: NSObject, URLSessionDataDelegate {
    let home: URL
    private let credentials: NativeSyncCredentials
    private let wifiOnly: Bool
    private let lock = NSLock()
    private var cancelled = false
    private var cancellationHandlers: [UUID:()->Void] = [:]
    private struct Pending { var data = Data(); var response: HTTPURLResponse?; var limit: Int; var continuation: CheckedContinuation<Data, Error>; var failure: Error? }
    private var pending: [Int:Pending] = [:]
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral; configuration.httpCookieStorage = nil; configuration.httpShouldSetCookies = false
        configuration.allowsCellularAccess = !wifiOnly; configuration.timeoutIntervalForRequest = 60; configuration.timeoutIntervalForResource = 120
        let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1
        return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    }()
    init(home: String, credentials: NativeSyncCredentials, wifiOnly: Bool = true) throws {
        guard let url = URL(string: home.hasSuffix("/") ? home : home+"/"), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { throw NativeSyncFailure.message(mobileText("请输入 HTTPS 电脑入口", "Please enter the HTTPS computer entry point")) }
        self.home = url; self.credentials = credentials; self.wifiOnly = wifiOnly
    }
    func cancel() { lock.lock(); cancelled = true;let handlers=Array(cancellationHandlers.values);cancellationHandlers.removeAll();lock.unlock();handlers.forEach{$0()};session.invalidateAndCancel() }
    func isCancelled() -> Bool {lock.lock();defer{lock.unlock()};return cancelled}
    func onCancel(_ handler:@escaping ()->Void) -> UUID {let id=UUID();lock.lock();if cancelled {lock.unlock();handler()}else{cancellationHandlers[id]=handler;lock.unlock()};return id}
    func removeCancellation(_ id:UUID){lock.lock();cancellationHandlers.removeValue(forKey:id);lock.unlock()}
    func data(_ path: String, method: String = "GET", body: Data? = nil, binary: Bool = false) async throws -> Data {
        guard !path.hasPrefix("/"), !path.contains(".."), let url = URL(string: "api/"+path, relativeTo: home)?.absoluteURL else { throw NativeSyncFailure.message(mobileText("同步路径无效", "Invalid synchronization path")) }
        var request = URLRequest(url: url); request.httpMethod = method; request.httpBody = body
        request.setValue(credentials.cookie, forHTTPHeaderField: "Cookie")
        request.setValue("https://"+(home.host ?? "")+(home.port.map { ":\($0)" } ?? ""), forHTTPHeaderField: "Origin")
        if credentials.cookie.contains("__Host-cloustra-account=") { request.setValue("1", forHTTPHeaderField: "X-Cloustra-Account") }
        if method != "GET" { request.setValue(credentials.csrf, forHTTPHeaderField: "X-Butler-Token"); request.setValue(binary ? "application/octet-stream" : "application/json", forHTTPHeaderField: "Content-Type") }
        return try await withCheckedThrowingContinuation { continuation in
            lock.lock(); defer { lock.unlock() }; guard !cancelled else { continuation.resume(throwing: CancellationError()); return }
            let task = session.dataTask(with: request); pending[task.taskIdentifier] = Pending(limit: path.contains("/blocks/") && method == "GET" ? 1024*1024 : 16*1024*1024, continuation: continuation); task.resume()
        }
    }
    func get<T: Decodable>(_ path: String, as type: T.Type) async throws -> T { try JSONDecoder().decode(type, from: await data(path)) }
    func post<T: Decodable, B: Encodable>(_ path: String, _ body: B, as type: T.Type) async throws -> T { try JSONDecoder().decode(type, from: await data(path,method:"POST",body:JSONEncoder().encode(body))) }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock(); if var value = pending[dataTask.taskIdentifier] { value.response = response as? HTTPURLResponse; pending[dataTask.taskIdentifier] = value }; lock.unlock(); completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock(); defer { lock.unlock() }; guard var value = pending[dataTask.taskIdentifier] else { return }
        if value.data.count+data.count > value.limit { value.failure = NativeSyncFailure.message(mobileText("主机响应超过协议上限", "Host response exceeds protocol limits")); dataTask.cancel() } else { value.data.append(data) }; pending[dataTask.taskIdentifier] = value
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); let value = pending.removeValue(forKey: task.taskIdentifier); lock.unlock(); guard let value else { return }
        if let error = value.failure ?? error { value.continuation.resume(throwing:error) }
        else if let status = value.response?.statusCode, (200..<300).contains(status) { value.continuation.resume(returning:value.data) }
        else { value.continuation.resume(throwing:NativeSyncHTTPError(status:value.response?.statusCode ?? 0)) }
    }
}
struct NativeSyncOK: Decodable { var accepted: Bool?; var resolved: Bool?; var preserved: Bool?; var conflict: Bool? }
struct NativeSyncRequest: Encodable { var requestId = UUID().uuidString.lowercased() }
#endif
