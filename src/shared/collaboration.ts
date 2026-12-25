export const AUTO_COLLABORATION_ROOM_PATH='cloustra:collaboration-room';
export const COLLABORATION_BUILDING_ID='69f0df80-2cb8-4ff5-96ec-8cc045fe0a81';
export const COLLABORATION_BUILDING_POSITION={x:550,y:225} as const;
export interface CollaborationDevice {id:string;name:string;online:boolean;platform?:string;connectionState?:'unknown'}
export interface CollaborationDirectory {accountId:string;currentHostId:string;localHostId?:string;brainId:string|null;devices:CollaborationDevice[]}
export type CollaborationDestination={kind:'web';hostId:string;url:string}|{kind:'native';hostId:string;lease:string};
export interface CollaborationBounds{x:number;y:number;width:number;height:number}
export interface CollaborationBridge {devices:()=>Promise<CollaborationDirectory>;embedded?:true;open:(id:string,lease:string)=>Promise<CollaborationDestination>;layout:(lease:string,bounds:CollaborationBounds|null)=>Promise<void>;close:(lease:string)=>Promise<void>}
export const COLLABORATION_READY='cloustra-collaboration-ready',COLLABORATION_VISIBILITY='cloustra-collaboration-visibility';
