import type {ChildProcess,SpawnOptions} from 'node:child_process';
import type {DirectPrincipal} from '../direct-manager.js';

export type RuntimeState='not-installed'|'stopped'|'starting'|'running'|'failed';
export type RuntimeManifest={upstreamCommit:string;nodeVersion:string;pnpmVersion:string;nodePath:string;gatewayEntry:string;viewerRoot:string};
export type BrowserLabRuntime={status():Promise<RuntimeState>;start():Promise<void>;stop():Promise<void>;getUpstreamPassword():Promise<string>};
export type BrowserLabOwner={kind:'local'}|{kind:'paired';principal:DirectPrincipal};
export type RuntimeOptions={
 root:string;manifest?:RuntimeManifest;
 spawn?:(file:string,args:readonly string[],options:SpawnOptions)=>ChildProcess;
 checkPorts?:()=>Promise<void>;
 waitReady?:(child:ChildProcess)=>Promise<void>;
 terminate?:(child:ChildProcess)=>Promise<void>;
};
