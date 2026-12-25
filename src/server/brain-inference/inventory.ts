import type {DeviceInferenceInventory,DeviceInferenceSession as Session} from './device.js';
/** Group readiness means every Cloustra model entry is admitted or fenced. It
 * does not claim that old native contexts can migrate, or qualify owner supply. */
export function accountInferenceInventory(input:{rooms:Session[];owned:{sessions:Session[];inFlight:number};harness:{sessions:Session[];inFlight:number};native:{sessions:Session[];inFlight:number};scopedOwned:Session[];nativeGuardInstalled:boolean;ownerBodyInstalled?:boolean;coordinatedNative?:boolean;nativeNeedsRestore?:boolean;serverNeedsRestore?:boolean;pendingNative:number;legacyBusy:boolean}):DeviceInferenceInventory {
 const {rooms,owned,harness,native}=input;
 const ownerReceiver=input.nativeGuardInstalled&&input.ownerBodyInstalled===true&&input.coordinatedNative===true;
 const reason=ownerReceiver
  ? [input.serverNeedsRestore?'切换前将核对原 Server 会话的权限。':'',input.nativeNeedsRestore?'部分原生会话需要恢复原进程的路由绑定。':'','原生会话执行前会核对原线程、权限和路由。'].filter(Boolean).join('')
  : '本人订阅池需要受控 Server 引擎和已连接的原生路由组件。团队池沿用原设备准入。';
 return {...ownerReceiver?{deviceSources:1 as const}:{},revision:ownerReceiver?'account-device-subscription-v1':'account-group-admission-v2',ready:false,groupReady:input.nativeGuardInstalled,
  scopedSessions:[...rooms,...native.sessions,...input.scopedOwned],
  inFlight:owned.inFlight+harness.inFlight+native.inFlight+input.pendingNative+Number(input.legacyBusy),
  reason,
  engines:['codex','codex-native','deepseek-harness','room-router'],
  sessions:[...rooms,...owned.sessions,...harness.sessions.filter(s=>!rooms.some(r=>r.id===s.id)),...native.sessions]};
}
