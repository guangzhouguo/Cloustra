#if os(iOS)
import Foundation
import Photos
import CryptoKit
import Network

let nativeSyncBlock = 1024*1024
struct NativeSyncItem { var key: String; var path: String; var stamp: String; var url: URL?; var resource: PHAssetResource?; var assetIndex: Int? }
func nativeSyncHash(_ data: Data) -> String { SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined() }
func nativeSyncManifest(_ file: URL, path: String, id: String, cancelled: ()->Bool = {false}) throws -> NativeSyncManifest {
    try nativeSyncPath(path); let handle = try FileHandle(forReadingFrom:file); defer { try? handle.close() }; var whole = SHA256(); var blocks: [String] = []; var size: Int64 = 0
    while true {
        if cancelled(){throw CancellationError()}
        var data = Data(); while data.count < nativeSyncBlock { let next = try handle.read(upToCount:nativeSyncBlock-data.count) ?? Data(); if next.isEmpty { break }; data.append(next) }
        if data.isEmpty { break }; size += Int64(data.count); guard size <= 4*1024*1024*1024 else { throw NativeSyncFailure.message(mobileText("文件超过 4 GiB 上限", "The file exceeds the maximum size of 4 GiB")) }; whole.update(data:data); blocks.append(nativeSyncHash(data))
    }
    return NativeSyncManifest(requestId:id,path:path,size:size,sha256:whole.finalize().map { String(format:"%02x",$0) }.joined(),blocks:blocks)
}

final class NativePhotoSource {
    private let assets: PHFetchResult<PHAsset>
    init() throws {
        let permission = PHPhotoLibrary.authorizationStatus(for:.readWrite)
        guard permission == .authorized || permission == .limited else { throw NativeSyncFailure.message(mobileText("请先授权相册读取", "Please authorize the album to read the content")) }
        let options = PHFetchOptions(); options.sortDescriptors = [NSSortDescriptor(key:"creationDate",ascending:true)]; assets = PHAsset.fetchAssets(with:options)
    }
    /// A saved payload may outlive a change to the limited-library selection.
    /// Recheck membership before resuming it, rather than relying on old access.
    func contains(_ key: String) -> Bool {
        let parts=key.split(separator:"|",maxSplits:2,omittingEmptySubsequences:false)
        guard parts.count==3 else { return false }
        let permission=PHPhotoLibrary.authorizationStatus(for:.readWrite)
        guard permission == .authorized || permission == .limited,
              let asset=PHAsset.fetchAssets(withLocalIdentifiers:[String(parts[0])],options:nil).firstObject else { return false }
        return PHAssetResource.assetResources(for:asset).contains { "\(asset.localIdentifier)|\($0.type.rawValue)|\($0.originalFilename)" == key }
    }
    /// Enumerate lazily around a saved cursor; do not materialize a large photo
    /// library in memory, and never infer deletions from limited permissions.
    func candidates(start: Int, job: String, store: NativeSyncStore, limit: Int = 20) throws -> [NativeSyncItem] {
        guard assets.count > 0 else { return [] }; var items: [NativeSyncItem] = []
        for step in 0..<assets.count {
            let index = (max(0,start)+step)%assets.count, asset = assets.object(at:index)
            let resources = PHAssetResource.assetResources(for:asset).filter { [.photo,.video,.pairedVideo,.fullSizePhoto,.fullSizeVideo].contains($0.type) }
            for resource in resources {
                let key = "\(asset.localIdentifier)|\(resource.type.rawValue)|\(resource.originalFilename)", stamp = "\(asset.modificationDate?.timeIntervalSince1970 ?? 0)|\(asset.pixelWidth)|\(asset.pixelHeight)|\(asset.duration)"
                if let base = try store.baseline(job,key), base.stamp == stamp { continue }
                let assetName = asset.localIdentifier.replacingOccurrences(of:"/",with:"_")
                var name = resource.originalFilename.precomposedStringWithCanonicalMapping
                for character in "\\/:<>\"|?*" { name = name.replacingOccurrences(of:String(character),with:"_") }
                name = name.trimmingCharacters(in:CharacterSet(charactersIn:". ").union(.controlCharacters)); name = String(name.suffix(100)); if name.isEmpty { name = "asset.bin" }
                let path = "相册/\(String(assetName.prefix(50)))_\(resource.type.rawValue)_\(name)"; try nativeSyncPath(path)
                items.append(NativeSyncItem(key:key,path:path,stamp:stamp,resource:resource,assetIndex:index)); if items.count >= limit { return items }
            }
        }; return items
    }
    func copy(_ item: NativeSyncItem, to file: URL, wifiOnly:Bool, cancellation:NativeSyncHTTP) async throws {
        guard let resource=item.resource else {throw NativeSyncFailure.message(mobileText("相册资源不可用", "The album resource is unavailable"))}
        guard FileManager.default.createFile(atPath:file.path,contents:nil) else {throw NativeSyncFailure.message(mobileText("无法准备相册暂存文件", "Unable to prepare the album for temporary storage of files"))}
        let output=try FileHandle(forWritingTo:file),manager=PHAssetResourceManager.default(),mutex=NSLock()
        let options=PHAssetResourceRequestOptions();options.isNetworkAccessAllowed=true
        var requestId:PHAssetResourceDataRequestID?,cancelId:UUID?,monitor:NWPathMonitor?,ended=false,total:Int64=0
        try await withCheckedThrowingContinuation {(continuation:CheckedContinuation<Void,Error>) in
            func finish(_ error:Error?){
                mutex.lock();if ended{mutex.unlock();return};ended=true;let request=requestId,handler=cancelId;mutex.unlock()
                monitor?.pathUpdateHandler=nil;monitor?.cancel();if let handler{cancellation.removeCancellation(handler)}
                if let error {if let request{manager.cancelDataRequest(request)};try? output.close();try? FileManager.default.removeItem(at:file);continuation.resume(throwing:error)}
                else{do{try output.synchronize();try output.close();continuation.resume()}catch{continuation.resume(throwing:error)}}
            }
            if wifiOnly{
                let path=NWPathMonitor();monitor=path;path.pathUpdateHandler={value in if value.status != .satisfied || value.isExpensive{finish(NativeSyncFailure.message(mobileText("等待 Wi-Fi 等非计费网络后继续", "Proceed after waiting for non-billing networks such as Wi-Fi")))}};path.start(queue:DispatchQueue(label:"cloustra.sync.photos-network"))
            }
            let request=manager.requestData(for:resource,options:options,dataReceivedHandler:{data in
                mutex.lock();if ended{mutex.unlock();return}
                do{total+=Int64(data.count);guard total<=4*1024*1024*1024 else{throw NativeSyncFailure.message(mobileText("相册资源超过 4 GiB 上限", "The album resources exceed the maximum limit of 4 GiB"))};try output.write(contentsOf:data);mutex.unlock()}
                catch{mutex.unlock();finish(error)}
            },completionHandler:{error in finish(error)})
            mutex.lock();requestId=request;let alreadyEnded=ended;mutex.unlock();if alreadyEnded{manager.cancelDataRequest(request)}
            let handler=cancellation.onCancel{finish(CancellationError())};mutex.lock();cancelId=handler;let completed=ended;mutex.unlock();if completed{cancellation.removeCancellation(handler)}
        }
    }

}

final class NativeFolderSource {
    let root: URL
    private var scoped = false
    init(bookmark: Data) throws {
        var stale = false; root = try URL(resolvingBookmarkData:bookmark,options:[],relativeTo:nil,bookmarkDataIsStale:&stale)
        guard !stale else { throw NativeSyncFailure.message(mobileText("文件夹授权已过期，请重新选择", "The folder authorization has expired. Please choose again")) }
        scoped = root.startAccessingSecurityScopedResource()
        guard scoped else { throw NativeSyncFailure.message(mobileText("文件夹授权不可用", "Folder authorization is not available")) }
        let info = try root.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey]); guard info.isDirectory == true, info.isSymbolicLink != true else { throw NativeSyncFailure.message(mobileText("请选择真实文件夹", "Please select a real folder")) }
    }
    deinit { if scoped { root.stopAccessingSecurityScopedResource() } }
    func item(_ url: URL, path: String) throws -> NativeSyncItem {
        try nativeSyncPath(path); let info = try url.resourceValues(forKeys:[.fileSizeKey,.contentModificationDateKey,.fileResourceIdentifierKey,.isSymbolicLinkKey,.isRegularFileKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true else { throw NativeSyncFailure.message(mobileText("同步只处理授权范围内的普通文件", "Synchronization only processes ordinary files within the authorized scope")) }
        let stamp = "\(info.fileSize ?? 0):\(info.contentModificationDate?.timeIntervalSince1970 ?? 0)"
        return NativeSyncItem(key:info.fileResourceIdentifier.map { String(describing:$0) } ?? path,path:path,stamp:stamp,url:url)
    }
    func scan() throws -> [NativeSyncItem] {
        var failed: Error?; var directory: ObjCBool = false
        guard FileManager.default.fileExists(atPath:root.path,isDirectory:&directory), directory.boolValue else { throw NativeSyncFailure.message(mobileText("来源目录不可用，未传播删除", "Source directory is unavailable. It has not been disseminated and deleted")) }
        guard let enumerator = FileManager.default.enumerator(at:root,includingPropertiesForKeys:[.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey],options:[.skipsHiddenFiles,.skipsPackageDescendants],errorHandler:{ _, error in failed = error; return false }) else { throw NativeSyncFailure.message(mobileText("无法完整读取来源目录", "Unable to read the source directory completely")) }
        var result: [NativeSyncItem] = []
        for case let url as URL in enumerator {
            let info = try url.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey]); if info.isSymbolicLink == true { enumerator.skipDescendants(); continue }
            if url.lastPathComponent == "node_modules" { enumerator.skipDescendants(); continue }
            if info.isRegularFile == true { let path = String(url.path.dropFirst(root.path.hasSuffix("/") ? root.path.count : root.path.count+1)); result.append(try item(url,path:path)); guard result.count <= 10000 else { throw NativeSyncFailure.message(mobileText("此来源超过 10000 个文件，请拆分目录", "This source contains more than 10,000 files. Please split the directory")) } }
        }
        if let failed { throw failed }; return result
    }
    private func location(_ path: String, create: Bool) throws -> URL {
        try nativeSyncPath(path); var current = root; let parts = path.components(separatedBy:"/")
        for (index,part) in parts.enumerated() {
            current.appendPathComponent(part); if FileManager.default.fileExists(atPath:current.path) {
                let info = try current.resourceValues(forKeys:[.isSymbolicLinkKey,.isDirectoryKey]); guard info.isSymbolicLink != true, index == parts.count-1 || info.isDirectory == true else { throw NativeSyncFailure.message(mobileText("同步路径包含链接或无效目录", "The synchronization path contains links or invalid directories")) }
            } else if create && index < parts.count-1 { try FileManager.default.createDirectory(at:current,withIntermediateDirectories:false) }
        }; return current
    }
    func copy(_ item: NativeSyncItem, to target: URL) async throws {
        guard let source = item.url else { throw NativeSyncFailure.message(mobileText("文件不可读", "The file is unreadable")) }
        try await Task.detached {
            var error: NSError?; var failure: Error?
            NSFileCoordinator(filePresenter:nil).coordinate(readingItemAt:source,options:.withoutChanges,error:&error) { url in do { try FileManager.default.copyItem(at:url,to:target) } catch { failure = error } }
            if let error { throw error }; if let failure { throw failure }
        }.value
        guard try self.item(source,path:item.path).stamp == item.stamp else { try? FileManager.default.removeItem(at:target); throw NativeSyncFailure.message(mobileText("源文件正在变化，稍后重试", "The source file is being updated. Please try again later")) }
    }
    private func recoveryDirectory() throws -> URL {
        var result = root
        for part in [".cloustra-sync","recycle"] {
            result.appendPathComponent(part,isDirectory:true)
            if !FileManager.default.fileExists(atPath:result.path) { try FileManager.default.createDirectory(at:result,withIntermediateDirectories:false) }
            let info = try result.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey]); guard info.isDirectory == true, info.isSymbolicLink != true else { throw NativeSyncFailure.message(mobileText("恢复目录不能使用链接", "The restore directory cannot use links")) }
        }; return result
    }
    func recycle(_ item: NativeSyncItem) throws {
        let url = try location(item.path,create:false); guard FileManager.default.fileExists(atPath:url.path) else { return }
        guard try self.item(url,path:item.path).stamp == item.stamp else { throw NativeSyncFailure.message(mobileText("文件出现新修改，已保留原件", "The file has been updated with new modifications. The original file remains intact")) }
        let target = try recoveryDirectory().appendingPathComponent(UUID().uuidString.lowercased()+"-"+url.lastPathComponent)
        try FileManager.default.moveItem(at:url,to:target)
    }
    func install(_ remote: NativeSyncRemoteFile, file: URL, previous: NativeSyncItem?) throws -> NativeSyncItem {
        try remote.validate(); let target = try location(remote.path,create:true)
        if FileManager.default.fileExists(atPath:target.path) { guard let previous, previous.path == remote.path, try item(target,path:remote.path).stamp == previous.stamp else { throw NativeSyncFailure.message(mobileText("目标出现本地修改，已停止覆盖", "Target is being modified locally. Overwriting has been stopped")) } }
        let temporary = target.deletingLastPathComponent().appendingPathComponent(".cloustra-temp-"+UUID().uuidString.lowercased())
        do {
            try FileManager.default.copyItem(at:file,to:temporary); let output = try FileHandle(forWritingTo:temporary); try output.synchronize(); try output.close()
            if let previous, previous.path == remote.path { try recycle(previous) }
            try FileManager.default.moveItem(at:temporary,to:target)
            if let previous, previous.path != remote.path { try recycle(previous) }
            return try item(target,path:remote.path)
        } catch { try? FileManager.default.removeItem(at:temporary); throw error }
    }
    func relocate(_ item: NativeSyncItem, path: String) throws -> NativeSyncItem {
        if path == item.path { return item }; let target = try location(path,create:true)
        guard !FileManager.default.fileExists(atPath:target.path) else { throw NativeSyncFailure.message(mobileText("冲突副本位置已有文件，请在文件中心处理", "There is already a file at the conflict copy location. Please handle it in the file center")) }
        try FileManager.default.moveItem(at:location(item.path,create:false),to:target); return try self.item(target,path:path)
    }
}
#endif
