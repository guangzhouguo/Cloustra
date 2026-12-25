#if os(iOS)
import Foundation
import Combine
import BackgroundTasks
import Photos
import UIKit
import Network
import Security

@MainActor public final class NativeFileSyncController: ObservableObject {
    public static let shared = NativeFileSyncController()
    static let backgroundID = "com.macbutler.filesync.processing"
    @Published var jobs: [NativeSyncJob] = []
    @Published var message: String?
    private var store: NativeSyncStore?
    private var active: [String:(UUID,NativeSyncHTTP)] = [:]
    private let deviceId: String
    private init() {
        let defaults=UserDefaults.standard, key="cloustra.fileSync.deviceId"
        deviceId=defaults.string(forKey:key) ?? UUID().uuidString.lowercased();defaults.set(deviceId,forKey:key)
        do { store=try NativeSyncStore();jobs=try store!.jobs() } catch { message=error.localizedDescription }
        BGTaskScheduler.shared.register(forTaskWithIdentifier:Self.backgroundID,using:nil) { task in
            guard let processing=task as? BGProcessingTask else { task.setTaskCompleted(success:false);return }
            processing.expirationHandler = { Task { @MainActor in self.expire() } }
            Task { @MainActor in await self.processAll();processing.setTaskCompleted(success:true);self.schedule() }
        }
        schedule()
    }
    private func schedule() {
        guard jobs.contains(where:{!$0.paused}) else { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:Self.backgroundID);return }
        let request=BGProcessingTaskRequest(identifier:Self.backgroundID);request.requiresNetworkConnectivity=true;request.requiresExternalPower=false;request.earliestBeginDate=Date(timeIntervalSinceNow:60)
        try? BGTaskScheduler.shared.submit(request)
    }
    private func expire() { let previous=active;active.removeAll();for (_,transport) in previous.values { transport.cancel() };message=mobileText("系统后台时段结束，已保留任务，下次继续", "System backend period has ended. The task has been retained and will continue next time");schedule() }
    private func networkAllowed(_ wifiOnly: Bool) async -> Bool {
        guard wifiOnly else { return true }
        return await withCheckedContinuation { continuation in
            let monitor=NWPathMonitor(),lock=NSLock();var resumed=false;monitor.pathUpdateHandler={ path in lock.lock();if resumed{lock.unlock();return};resumed=true;lock.unlock();monitor.cancel();continuation.resume(returning:path.status == .satisfied && !path.isExpensive) };monitor.start(queue:DispatchQueue(label:"cloustra.sync.network"))
        }
    }
    func add(home:String,credentials:NativeSyncCredentials,name:String,source:String,mode:String,bookmark:Data?,rootId:String?,wifiOnly:Bool) throws {
        guard let store else { throw NativeSyncFailure.message(mobileText("同步状态尚未就绪", "Synchronization status is not ready yet")) }
        guard !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,name.count<=180,
              ["folder","photos","contacts","calendar"].contains(source),["backup","two-way"].contains(mode),
              source=="folder" || mode=="backup",source != "folder" || bookmark != nil else { throw NativeSyncFailure.message(mobileText("请检查来源名称、授权与传输方式", "Please check the source name, authorization, and transmission method")) }
        _=try NativeSyncHTTP(home:home,credentials:credentials,wifiOnly:wifiOnly)
        if source != "folder",jobs.contains(where:{$0.source==source && $0.home==home}) { throw NativeSyncFailure.message(mobileText("此主机已有此来源的任务，请恢复原任务", "This host already has tasks from this source. Please restore the original tasks")) }
        if NativeDeviceBackupSource.supported.contains(source) { try NativeDeviceBackupSource.checkPermission(source) }
        if let bookmark {
            let selected=try NativeFolderSource(bookmark:bookmark)
            for job in jobs where job.source=="folder" { if let saved=job.bookmark,let existing=try? NativeFolderSource(bookmark:saved) { let a=selected.root.standardizedFileURL.path,b=existing.root.standardizedFileURL.path;guard a != b && !a.hasPrefix(b+"/") && !b.hasPrefix(a+"/") else { throw NativeSyncFailure.message(mobileText("此文件夹与已有同步来源重叠", "This folder overlaps with existing synchronized sources")) } } }
        }
        var bytes=Data(count:32);let random=bytes.withUnsafeMutableBytes{SecRandomCopyBytes(kSecRandomDefault,32,$0.baseAddress!)};guard random==errSecSuccess else { throw NativeSyncFailure.message(mobileText("无法生成设备证明", "Unable to generate device proof")) }
        let secret=bytes.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
        let job=NativeSyncJob(deviceId:deviceId,deviceSecret:secret,name:name,home:home,mode:mode,source:source,bookmark:bookmark,rootId:rootId,wifiOnly:wifiOnly)
        try store.credentials(job.id,credentials);try store.save(job);jobs=try store.jobs();schedule();Task { await run(job.id) }
    }
    func pause(_ id:String,_ paused:Bool) {
        guard let store,let index=jobs.firstIndex(where:{$0.id==id}) else { return };jobs[index].paused=paused;jobs[index].state=paused ? "已暂停" : "等待同步"
        if paused { active[id]?.1.cancel() };do { try store.save(jobs[index]) } catch { message=error.localizedDescription };schedule();if !paused { Task { await run(id) } }
    }
    func processAll() async { for job in jobs where !job.paused { await run(job.id) } }
    func run(_ id:String) async {
        guard let store,let current=jobs.first(where:{$0.id==id}),!current.paused,active[id]==nil else { return }
        guard await networkAllowed(current.wifiOnly) else { message=mobileText("等待 Wi-Fi 等非计费网络", "Waiting for non-billing networks such as Wi-Fi");schedule();return }
        do {
            let transport=try NativeSyncHTTP(home:current.home,credentials:store.credentials(id),wifiOnly:current.wifiOnly),generation=UUID();active[id]=(generation,transport)
            defer { transport.cancel();if active[id]?.0==generation { active.removeValue(forKey:id) } }
            var job=current;job.state="正在同步";try store.save(job);jobs=try store.jobs()
            let runner=NativeSyncRunner(store:store,api:transport) { [weak self] in guard let self,self.active[id]?.0==generation,self.jobs.first(where:{$0.id==id})?.paused==false else { throw CancellationError() } }
            var (updated,more)=try await runner.run(job)
            guard jobs.first(where:{$0.id==id})?.paused==false else { return };updated.lastSyncAt=Date();updated.state=more ? "已完成一批，等待继续" : "已同步";try store.save(updated);jobs=try store.jobs();message=nil
            if more,UIApplication.shared.applicationState == .active { Task { try? await Task.sleep(for:.seconds(1));await self.run(id) } }
        } catch {
            if var job=(try? store.jobs())?.first(where:{$0.id==id}) { if !job.paused { job.state=error.localizedDescription;if let http=error as? NativeSyncHTTPError,[401,403].contains(http.status) { job.paused=true } };try? store.save(job) };jobs=(try? store.jobs()) ?? jobs;message=error.localizedDescription
        };schedule()
    }
    func reauthorize(_ id:String,home:String,credentials:NativeSyncCredentials) async throws {
        guard let store,var job=jobs.first(where:{$0.id==id}),job.home==home else { throw NativeSyncFailure.message(mobileText("请先登录并确认原目标主机", "Please log in first and confirm the original target Host")) }
        pause(id,true);let api=try NativeSyncHTTP(home:job.home,credentials:credentials,wifiOnly:false);defer{api.cancel()}
        struct Proof:Encodable{var requestId=UUID().uuidString.lowercased();var deviceId:String;var deviceSecret:String}
        struct Found:Decodable{var id:String}
        let proof=Proof(deviceId:job.deviceId,deviceSecret:job.deviceSecret)
        if job.binding.isEmpty { do{let found=try await api.post("files/sync/recover",proof,as:Found.self);job.binding=found.id}catch let error as NativeSyncHTTPError where error.status==404{} }
        else { _=try await api.post("files/sync/bindings/\(job.binding)/rebind",proof,as:Found.self) }
        try store.credentials(id,credentials);job.paused=false;job.state="等待重新核对";try store.save(job);jobs=try store.jobs();schedule();Task{await run(id)}
    }
    func revoke(home:URL) {
        guard let store else { return }
        for index in jobs.indices where URL(string:jobs[index].home)?.host==home.host { jobs[index].paused=true;jobs[index].state="帐号已退出，请重新授权";active[jobs[index].id]?.1.cancel();try? store.credentials(jobs[index].id,nil);try? store.save(jobs[index]) };schedule()
    }
}
#endif
