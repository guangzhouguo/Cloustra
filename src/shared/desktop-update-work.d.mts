export interface UpdateReceipt {requestId:string;threadId:string;turnId:string|null;status:string}
export interface UpdateBridge {request<T>(method:string,params?:unknown):Promise<T>}
export function idleCodexReceipts(records:UpdateReceipt[],bridge:UpdateBridge):Promise<Set<string>>;
export function desktopUpgradeWorkPending(dataDir:string,active:number,idleReceipts?:ReadonlySet<string>):boolean;
