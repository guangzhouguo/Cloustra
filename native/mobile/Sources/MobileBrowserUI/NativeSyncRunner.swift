#if os(iOS)
import Foundation
import CryptoKit

@MainActor final class NativeSyncRunner {
    let store: NativeSyncStore
    let api: NativeSyncHTTP
    let check: () throws -> Void
    private var needsAnotherRound = false
    init(store: NativeSyncStore, api: NativeSyncHTTP, check: @escaping () throws -> Void) { self.store=store;self.api=api;self.check=check }
    private func path(_ job: NativeSyncJob, _ suffix: String) throws -> String { guard UUID(uuidString:job.binding) != nil else { throw NativeSyncFailure.message(mobileText("同步来源编号无效", "Invalid synchronization source number")) }; return "files/sync/bindings/\(job.binding)/\(suffix)" }
    private func remember(_ job: NativeSyncJob, item: NativeSyncItem, remote: NativeSyncRemoteFile, hash: String, stamp: String? = nil) throws {
        try store.remember(job.id,NativeSyncBaseline(key:item.key,path:item.path,stamp:stamp ?? item.stamp,hash:hash,remote:remote))
    }
    private func stage(_ job: NativeSyncJob, item: NativeSyncItem, previous: NativeSyncRemoteFile?, folder: NativeFolderSource?, photo: NativePhotoSource?, device: NativeDeviceBackupSource? = nil) async throws -> NativeSyncPending {
        let id = UUID().uuidString.lowercased(), file = try store.file(id); try check()
        if let folder { try await folder.copy(item,to:file) } else if let photo { try await photo.copy(item,to:file,wifiOnly:job.wifiOnly,cancellation:api) } else if let device { try device.copy(to:file) } else { throw NativeSyncFailure.message(mobileText("来源不可用", "Source unavailable")) }
        try check();let transport=api; var manifest = try await Task.detached { try nativeSyncManifest(file,path:item.path,id:id,cancelled:{transport.isCancelled()}) }.value; try check()
        if let previous { manifest.fileId=previous.id;manifest.baseRevision=previous.revision }
        let pending = NativeSyncPending(kind:"upload",localKey:item.key,localPath:item.path,localStamp:item.stamp,manifest:manifest,commitId:UUID().uuidString.lowercased());try store.pending(job.id,pending);return pending
    }
    private func upload(_ job: NativeSyncJob, pending: NativeSyncPending, folder: NativeFolderSource?, renewal: Bool = false) async throws -> NativeSyncRemoteFile {
        guard let manifest=pending.manifest, let commitId=pending.commitId else { throw NativeSyncFailure.message(mobileText("上传回执缺失", "Upload receipt form is missing")) }; try check()
        let suffix = "uploads/\(manifest.requestId)/commit", request = NativeSyncRequest(requestId:commitId);var result:NativeSyncCommit?
        do { result = try await api.post(path(job,suffix),request,as:NativeSyncCommit.self) } catch let error as NativeSyncHTTPError where [404,409].contains(error.status) { }
        try check()
        if result == nil {
            let prepared:NativeSyncPrepared
            do { prepared=try await api.post(path(job,"uploads"),manifest,as:NativeSyncPrepared.self) }
            catch let error as NativeSyncHTTPError where error.status==410 && !renewal {
                var renewed=pending, next=manifest;next.requestId=UUID().uuidString.lowercased();renewed.payloadId=pending.payloadId ?? manifest.requestId;renewed.manifest=next;renewed.commitId=UUID().uuidString.lowercased();try store.pending(job.id,renewed);return try await upload(job,pending:renewed,folder:folder,renewal:true)
            }
            guard UUID(uuidString:prepared.uploadId) != nil, prepared.blockBytes==nativeSyncBlock else { throw NativeSyncFailure.message(mobileText("主机分块协议不兼容", "Host block protocol is incompatible")) }
            if let saved=prepared.result { result=saved } else {
                let input=try FileHandle(forReadingFrom:store.file(pending.payloadId ?? manifest.requestId));defer { try? input.close() }
                for index in prepared.missing {
                    try check();guard manifest.blocks.indices.contains(index) else { throw NativeSyncFailure.message(mobileText("主机块位置无效", "Invalid Host block location")) }
                    try input.seek(toOffset:UInt64(index*nativeSyncBlock));let bytes=try input.read(upToCount:Int(min(Int64(nativeSyncBlock),manifest.size-Int64(index*nativeSyncBlock)))) ?? Data()
                    guard nativeSyncHash(bytes)==manifest.blocks[index] else { throw NativeSyncFailure.message(mobileText("设备暂存内容校验失败", "Failed to verify the content stored in the device")) }
                    _ = try await api.data(path(job,"uploads/\(prepared.uploadId)/blocks/\(index)"),method:"PUT",body:bytes,binary:true);try check()
                }
                result=try await api.post(path(job,suffix),request,as:NativeSyncCommit.self)
            }
        }
        try check();guard let result else { throw NativeSyncFailure.message(mobileText("主机尚未确认保存", "The host has not confirmed the save")) };try result.file.validate()
        var item=NativeSyncItem(key:pending.localKey,path:pending.localPath,stamp:pending.localStamp)
        // A host-side conflict copy must not rename a read-only backup source.
        if job.mode=="two-way",let folder,let local=try folder.scan().first(where:{$0.key==pending.localKey || $0.path==pending.localPath}) {
            item=try folder.relocate(local,path:result.file.path);if item.key != pending.localKey { try store.forget(job.id,pending.localKey) }
        }
        try remember(job,item:item,remote:result.file,hash:manifest.sha256,stamp:pending.localStamp);try store.pending(job.id,nil);try? FileManager.default.removeItem(at:store.file(pending.payloadId ?? manifest.requestId));needsAnotherRound = needsAnotherRound || result.conflict;return result.file
    }
    private struct Download:Decodable { var size:Int64;var sha256:String;var blockBytes:Int;var blocks:[String] }
    private func download(_ job:NativeSyncJob,remote:NativeSyncRemoteFile,folder:NativeFolderSource,previous:NativeSyncItem?) async throws {
        try remote.validate();try check();let manifest=try await api.get(path(job,"files/\(remote.id)/manifest?revision=\(remote.revision)"),as:Download.self)
        guard manifest.size==remote.size,manifest.sha256==remote.sha256,manifest.blockBytes==nativeSyncBlock,manifest.blocks.count==Int((manifest.size+Int64(nativeSyncBlock)-1)/Int64(nativeSyncBlock)) else { throw NativeSyncFailure.message(mobileText("下载清单与文件版本不符", "The downloaded list does not match the file version")) }
        let file=store.staging.appendingPathComponent("download-"+remote.id);if !FileManager.default.fileExists(atPath:file.path){FileManager.default.createFile(atPath:file.path,contents:nil)}
        let output=try FileHandle(forUpdating:file);var whole=SHA256()
        do {
            try output.truncate(atOffset:UInt64(manifest.size))
            for (index,expected) in manifest.blocks.enumerated() {
                try check();let length=Int(min(Int64(nativeSyncBlock),manifest.size-Int64(index*nativeSyncBlock)));try output.seek(toOffset:UInt64(index*nativeSyncBlock));var bytes=try output.read(upToCount:length) ?? Data()
                if bytes.count != length || nativeSyncHash(bytes) != expected { bytes=try await api.data(path(job,"files/\(remote.id)/blocks/\(index)?revision=\(remote.revision)"));try check() }
                guard bytes.count==length,nativeSyncHash(bytes)==expected else { throw NativeSyncFailure.message(mobileText("下载内容块校验失败", "Failed to verify the download content block")) }
                try output.seek(toOffset:UInt64(index*nativeSyncBlock));try output.write(contentsOf:bytes);try output.synchronize();whole.update(data:bytes)
            }
            guard whole.finalize().map({String(format:"%02x",$0)}).joined()==manifest.sha256 else { throw NativeSyncFailure.message(mobileText("下载文件完整性校验失败", "Failed to verify the integrity of the downloaded file")) };try output.close()
        } catch { try? output.close();throw error }
        try check();let installed=try folder.install(remote,file:file,previous:previous);try remember(job,item:installed,remote:remote,hash:manifest.sha256);try? FileManager.default.removeItem(at:file)
    }
    private struct Create:Encodable { var requestId:String;var deviceId:String;var deviceSecret:String;var name:String;var platform="ios";var source:String;var mode:String;var rootId:String? }
    private struct Binding:Decodable { var id:String }
    private struct Delete:Encodable { var requestId:String;var fileId:String;var baseRevision:Int }
    private struct Ack:Encodable { var cursor:Int64;var generation:Int }
    func run(_ input:NativeSyncJob) async throws -> (NativeSyncJob,Bool) {
        var job=input;try check()
        guard ["folder","photos","contacts","calendar"].contains(job.source),job.source=="folder" || job.mode=="backup" else { throw NativeSyncFailure.message(mobileText("系统数据只支持单向备份", "System data only supports one-way backup")) }
        // Check current permission before even resuming a staged upload.
        let photos=try job.source=="photos" ? NativePhotoSource() : nil
        if NativeDeviceBackupSource.supported.contains(job.source) { try NativeDeviceBackupSource.checkPermission(job.source) }
        if job.binding.isEmpty {
            let wireSource=NativeDeviceBackupSource.supported.contains(job.source) ? "app-backup" : job.source
            let binding=try await api.post("files/sync/bindings",Create(requestId:job.id,deviceId:job.deviceId,deviceSecret:job.deviceSecret,name:job.name,source:wireSource,mode:job.mode,rootId:job.rootId),as:Binding.self);try check();guard UUID(uuidString:binding.id) != nil else { throw NativeSyncFailure.message(mobileText("主机返回的来源编号无效", "Invalid source number returned by the host")) };job.binding=binding.id;try store.save(job)
        }
        var state=try await api.get(path(job,"state"),as:NativeSyncSnapshot.self);try check();guard state.protocolVersion==1 else { throw NativeSyncFailure.message("主机同步协议需要更新") }
        if state.generation != job.generation {
            var retained=try store.pending(job.id)
            if retained?.kind=="upload",var manifest=retained?.manifest {retained?.payloadId=retained?.payloadId ?? manifest.requestId;manifest.requestId=UUID().uuidString.lowercased();manifest.fileId=nil;manifest.baseRevision=nil;retained?.manifest=manifest;retained?.commitId=UUID().uuidString.lowercased()}else{retained=nil}
            try store.reset(job.id,keeping:retained);job.generation=state.generation
        };guard job.source=="folder" || state.mode=="backup" else { throw NativeSyncFailure.message(mobileText("主机的系统数据任务必须采用单向备份", "The system data task of the Host must use one-way backup")) };job.mode=state.mode;try store.save(job)
        let folder=try job.source=="folder" ? job.bookmark.map{try NativeFolderSource(bookmark:$0)} : nil
        if job.source=="folder" && folder==nil { throw NativeSyncFailure.message(mobileText("缺少文件夹授权", "Missing folder authorization")) }
        var device:NativeDeviceBackupSource?
        if NativeDeviceBackupSource.supported.contains(job.source) {
            let transport=api,source=job.source
            device=try await Task.detached { try NativeDeviceBackupSource(source:source,cancelled:{transport.isCancelled()}) }.value
            try check()
        }
        if let pending=try store.pending(job.id) {
            if pending.kind=="upload" {
                let stillAuthorized=(photos?.contains(pending.localKey) ?? true) && (device.map{$0.item.key==pending.localKey && $0.item.stamp==pending.localStamp} ?? true)
                if stillAuthorized { _=try await upload(job,pending:pending,folder:folder) }
                else {
                    // Never send an old full-address-book snapshot after the
                    // user restricts Contacts, or a now-hidden photo resource.
                    try store.pending(job.id,nil)
                    if let payload=pending.payloadId ?? pending.manifest?.requestId { try? FileManager.default.removeItem(at:store.file(payload)) }
                }
            }
            else if job.mode=="two-way",let id=pending.deleteId,let revision=pending.deleteRevision,let requestId=pending.requestId { _=try await api.post(path(job,"delete"),Delete(requestId:requestId,fileId:id,baseRevision:revision),as:NativeSyncOK.self);try check();try store.forget(job.id,pending.localKey);try store.pending(job.id,nil) }
            else { try store.pending(job.id,nil) }
            state=try await api.get(path(job,"state"),as:NativeSyncSnapshot.self)
        }
        var operations=0
        if let photos {
            let items=try photos.candidates(start:job.photoCursor,job:job.id,store:store)
            for item in items { let base=try store.baseline(job.id,item.key),pending=try await stage(job,item:item,previous:base?.remote,folder:nil,photo:photos);_=try await upload(job,pending:pending,folder:nil);job.photoCursor=item.assetIndex ?? 0;try store.save(job);operations+=1 }
        } else if let device {
            try check();let item=device.item,base=try store.baseline(job.id,item.key)
            if base?.stamp != item.stamp {
                let pending=try await stage(job,item:item,previous:base?.remote,folder:nil,photo:nil,device:device)
                _=try await upload(job,pending:pending,folder:nil);operations+=1
            }
        } else if let folder {
            let snapshot=try await api.get(path(job,"snapshot"),as:NativeSyncSnapshot.self);try check();guard snapshot.complete==true,let entries=snapshot.files,entries.count<=10000 else { throw NativeSyncFailure.message("主机未提供完整清单，未传播删除") };state=snapshot
            for entry in entries { try entry.validate() };guard Set(entries.map{$0.id}).count==entries.count else{throw NativeSyncFailure.message(mobileText("主机清单包含重复编号", "The Host list contains duplicate numbers"))};let remote=Dictionary(uniqueKeysWithValues:entries.filter{$0.kind=="file"}.map{($0.id,$0)}),locals=try folder.scan(),bases=try store.baselines(job.id),keys=Set(locals.map{$0.key});var handled=Set<String>()
            if job.mode=="two-way" { let deleted=bases.filter{!keys.contains($0.key)&&remote[$0.remote.id] != nil};guard deleted.count<20 || deleted.count*2<bases.count else { throw NativeSyncFailure.message(mobileText("检测到大量删除，请先在主机文件中心确认", "Multiple deletions detected. Please confirm in the Host File Center first")) } }
            for item in locals {
                try check();let base=try store.baseline(job.id,item.key) ?? bases.first(where:{$0.path==item.path}),current=base.flatMap{remote[$0.remote.id]};if let base { handled.insert(base.remote.id) }
                let changed=base==nil || base!.stamp != item.stamp || base!.path != item.path
                if !changed,let current { if job.mode=="two-way",current.sha256 != base!.hash || current.path != base!.path { try await download(job,remote:current,folder:folder,previous:item);operations+=1 };if operations>=20 { break };continue }
                if !changed,current==nil,base != nil,job.mode=="two-way",snapshot.removedIds?.contains(base!.remote.id)==true { try folder.recycle(item);try store.forget(job.id,item.key);operations+=1 }
                else {
                    let pending=try await stage(job,item:item,previous:current != nil || snapshot.removedIds?.contains(base?.remote.id ?? "")==true ? base?.remote : nil,folder:folder,photo:nil)
                    if let manifest=pending.manifest {
                        if let base,manifest.sha256==base.hash,item.path==base.path,let current,job.mode=="two-way" { try store.pending(job.id,nil);try? FileManager.default.removeItem(at:store.file(manifest.requestId));try await download(job,remote:current,folder:folder,previous:item) }
                        else if base==nil,let same=remote.values.first(where:{$0.path==item.path&&$0.sha256==manifest.sha256}) { try remember(job,item:item,remote:same,hash:manifest.sha256);handled.insert(same.id);try store.pending(job.id,nil);try? FileManager.default.removeItem(at:store.file(manifest.requestId)) }
                        else { let saved=try await upload(job,pending:pending,folder:folder);handled.insert(saved.id) }
                    };operations+=1
                };if operations>=20 { break }
            }
            if job.mode=="two-way",operations<20 {
                for base in bases where !keys.contains(base.key) && !handled.contains(base.remote.id) {
                    guard let current=remote[base.remote.id] else { try store.forget(job.id,base.key);continue };let request=Delete(requestId:UUID().uuidString.lowercased(),fileId:base.remote.id,baseRevision:base.remote.revision)
                    try store.pending(job.id,NativeSyncPending(kind:"delete",localKey:base.key,localPath:base.path,localStamp:base.stamp,deleteId:request.fileId,deleteRevision:request.baseRevision,requestId:request.requestId));let result=try await api.post(path(job,"delete"),request,as:NativeSyncOK.self);try check();try store.pending(job.id,nil);try store.forget(job.id,base.key);handled.insert(base.remote.id);if result.conflict==true { try await download(job,remote:current,folder:folder,previous:nil) };operations+=1;if operations>=20 { break }
                }
                let known=Set(try store.baselines(job.id).map{$0.remote.id})
                if operations<20 { for current in remote.values where !known.contains(current.id) && !handled.contains(current.id) { try await download(job,remote:current,folder:folder,previous:nil);operations+=1;if operations>=20 { break } } }
            }
        }
        try check();_=try await api.post(path(job,"ack"),Ack(cursor:state.cursor,generation:state.generation),as:NativeSyncOK.self);try check();return (job,operations>=20 || needsAnotherRound)
    }
}
#endif
