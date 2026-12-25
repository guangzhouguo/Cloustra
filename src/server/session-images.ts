import { lstat, realpath } from 'node:fs/promises';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { markdownImageDestinations } from '../shared/artifact-references.js';
import { localImageSource } from './adapters/codex-images.js';
import { validLocator, type ImageLocator, type ImageData } from './session-image-source.js';
import { SessionImageReader } from './session-image-reader.js';
import { isMacDownloadsPath } from './uw/mac-downloads.js';
export { imageMime, decodeImageDataUrl } from './session-image-source.js';
import type { SessionDetail, SessionImage, SessionImageSource, SessionItem } from '../shared/types.js';

const MAX_ENTRIES = 2048;
const LIFETIME_MS = 30 * 60 * 1000;
type ManagedScope = {desktopId:string;cwd:string};
type ImageRecord = ImageLocator & { name:string; fingerprint: string; expiresAt: number; threadId:string|null; sessionKey:string; managed?:ManagedScope };
type ValidatedDescriptor = { token: string; expiresAt: number };

/** Revisions come from native updated_at_ordinal. Older schemas instead use
 * database/WAL metadata, so a payload update cannot reuse a legacy descriptor. */
async function nativeDescriptorKey(scope: string, source: SessionImageSource, revision?: number): Promise<string | undefined> {
  if (source.encoding !== 'codex-history-image' || !validLocator(source.locator) || !isAbsolute(source.path)
    || source.path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(source.path)) return;
  try {
    const info = await lstat(source.path);
    if (!info.isFile()) return;
    const resolved = await realpath(source.path);
    const identity = `${resolved}:${info.dev}:${info.ino}:${info.birthtimeMs}`;
    let version: unknown;
    if (Number.isSafeInteger(revision) && revision! >= 0) version = ['revision', revision];
    else {
      const wal = await lstat(resolved + '-wal').catch(() => undefined);
      version = ['metadata', info.size, info.mtimeMs, info.ctimeMs,
        // SQLite may create an empty WAL during the first read-only open; it
        // contains no payload update and must not invalidate that first read.
        wal?.size ? [wal.dev, wal.ino, wal.size, wal.mtimeMs, wal.ctimeMs] : null];
    }
    return createHash('sha256').update(JSON.stringify([scope, source.id, source.locator, identity, version])).digest('hex');
  } catch { return; }
}

/** Bounded, transient references tied to images actually found in session history. */
export class SessionImages {
  private readonly secret = randomBytes(32);
  private readonly records = new Map<string, ImageRecord>();
  private readonly validated = new Map<string, ValidatedDescriptor>();
  private readonly reader = new SessionImageReader();
  private readonly registering = new Map<string, Promise<SessionImage>>();
  private readonly deferred = new Map<string,string|null>();
  private readonly capacityWaiters = new Set<string>();
  private readonly unavailable = new Map<string, number>();
  private readonly changed = new Set<string>();
  private checkingScope?:Promise<boolean>;
  private checkedScopeAt=-Infinity;
  private notifyTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(private options:{onChange?:(threadId:string)=>void;managedScope?:(id:string)=>ManagedScope|undefined;checkScope?:()=>Promise<unknown>}={}){}
  private notify(threadId:string|null,delay=50){
    if(!threadId||this.closed||!this.options.onChange)return;
    this.changed.add(threadId);
    this.notifyTimer??=setTimeout(()=>{this.notifyTimer=undefined;const ids=[...this.changed];this.changed.clear();for(const id of ids)this.options.onChange?.(id);},delay);
    this.notifyTimer.unref();
  }
  async close(){this.closed=true;clearTimeout(this.notifyTimer);await this.reader.close();}


  private prune() {
    const now = Date.now();
    for (const [key, record] of this.records) if (record.expiresAt < now) this.records.delete(key);
    while (this.records.size > MAX_ENTRIES) this.records.delete(this.records.keys().next().value!);
    for (const [key, value] of this.validated) if (value.expiresAt < now || !this.records.has(value.token)) this.validated.delete(key);
    for(const [key,until] of this.unavailable)if(until<Date.now())this.unavailable.delete(key);
    while(this.unavailable.size>MAX_ENTRIES)this.unavailable.delete(this.unavailable.keys().next().value!);
    while (this.validated.size > MAX_ENTRIES) this.validated.delete(this.validated.keys().next().value!);
  }

  private async register(scope: string, sessionKey:string, threadId:string|null, source: SessionImageSource, revision?: number, defer=false,managed?:ManagedScope): Promise<SessionImage> {
    const descriptor: SessionImage = { id: source.id, name: source.name.slice(0, 240) };
    if (source.sourceUrl && source.encoding !== 'codex-history-image') descriptor.sourceUrl = source.sourceUrl;
    // Even the metadata lookup for a thumbnail cache key can prompt for Downloads access.
    if (source.encoding !== 'codex-history-image' && isMacDownloadsPath(source.path)) {
      return { ...descriptor, unavailable: true };
    }
    this.prune();
    let cacheKey = await nativeDescriptorKey(scope, source, revision);
    if(!cacheKey&&source.encoding!=='codex-history-image'){
      try{const st=await lstat(source.path);cacheKey=createHash('sha256').update(JSON.stringify([scope,source,st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs])).digest('hex');}catch{}
    }
    if(!cacheKey||this.closed)return {...descriptor,unavailable:true};
    const cached = cacheKey ? this.validated.get(cacheKey) : undefined;
    const registered = cached ? this.records.get(cached.token) : undefined;
    if (cacheKey && cached && registered) {
      const expiresAt = Date.now() + LIFETIME_MS;
      this.records.delete(cached.token); this.records.set(cached.token, { ...registered, expiresAt });
      this.validated.delete(cacheKey); this.validated.set(cacheKey, { token: cached.token, expiresAt });
      return { ...descriptor, thumbnail: true, url: `/api/session-images/${cached.token}` };
    }
    if(this.unavailable.has(cacheKey))return {...descriptor,unavailable:true};
    let work=this.registering.get(cacheKey);
    if(!work){
      if(this.registering.size>=32){
        if(!defer){
          await Promise.race(this.registering.values()).catch(()=>{});
          return this.register(scope,sessionKey,threadId,source,revision,false,managed);
        }
        if(defer&&threadId&&this.capacityWaiters.size<MAX_ENTRIES)this.capacityWaiters.add(threadId);
        return {...descriptor,pending:true};
      }
      const key=cacheKey;
      let failed=false;
      work=(async()=>{
        const image=await this.reader.read(managed?{path:source.path,workspaceImage:true}:source,false);
        if(!image){this.unavailable.set(key,Date.now()+5000);return {...descriptor,unavailable:true};}
        const token=createHmac('sha256',this.secret).update(JSON.stringify([scope,source.id,image.path,image.fingerprint,source.encoding,source.locator])).digest('base64url');
        this.records.delete(token);
        this.records.set(token,{sessionKey,threadId,name:descriptor.name,path:image.path,fingerprint:image.fingerprint,expiresAt:Date.now()+LIFETIME_MS,encoding:source.encoding,locator:source.locator,...(managed?{managed,workspaceImage:true}:{})});
        this.validated.set(key,{token,expiresAt:Date.now()+LIFETIME_MS});this.prune();
        return {...descriptor,thumbnail:true,url:`/api/session-images/${token}`};
      })().catch(error=>{failed=true;throw error;}).finally(()=>{
        this.registering.delete(key);this.notify(this.deferred.get(key)??null,failed?1000:50);this.deferred.delete(key);
        for(const id of this.capacityWaiters)this.notify(id,failed?1000:50);this.capacityWaiters.clear();
      });
      this.registering.set(key,work);
      // Deferred live readers receive a notification, not an unhandled rejection.
      void work.catch(()=>{});
    }
    if(defer)this.deferred.set(cacheKey,threadId);
    return defer?{...descriptor,pending:true}:work;
  }

  private managedScope(id:string){
    try{return this.options.managedScope?.(id);}catch{return undefined;}
  }
  // Projecting a list can share a recent status. Serving actual bytes must
  // recheck the host grant even for tokens issued earlier in this process.
  private async verifyScope(fresh=false){
    if(!this.options.checkScope)return true;
    if(!this.checkingScope){
      if(!fresh&&Date.now()-this.checkedScopeAt<2000)return true;
      this.checkingScope=this.options.checkScope().then(()=>{
        this.checkedScopeAt=Date.now();
        return true;
      },()=>{this.checkedScopeAt=-Infinity;return false;}).finally(()=>{this.checkingScope=undefined;});
    }
    return this.checkingScope;
  }
  private authorized(record:ImageRecord){
    if(!record.managed)return true;
    const scope=record.threadId&&this.managedScope(record.threadId);
    return !!scope&&scope.desktopId===record.managed.desktopId&&scope.cwd===record.managed.cwd;
  }
  /** Only explicit Markdown in the linked original session can name files in
   * the current host grant. A room's directory is not a grant. */
  async projectManaged(detail:SessionDetail,signal?:AbortSignal):Promise<SessionDetail>{
    const {session}=detail;
    if(session.provider!=='antigravity'||session.archived||!session.capabilities.read)return detail;
    if(!detail.items.some(item=>item.role==='assistant'&&item.text.includes('](')&&/\.(?:png|jpe?g|webp|gif)\b/i.test(item.text)))return detail;
    signal?.throwIfAborted();
    if(!await this.verifyScope())return detail;
    signal?.throwIfAborted();
    const scope=this.managedScope(session.id);
    if(!scope||session.cwd!==scope.cwd||!isAbsolute(scope.cwd)||scope.cwd===parse(scope.cwd).root||/^[\\/]{2}/.test(scope.cwd))return detail;
    const items=[...detail.items],sessionKey=JSON.stringify([session.provider,session.id]);
    let remaining=64,budget=512*1024,changed=false;
    for(let i=items.length-1;i>=0&&remaining&&budget;i--){
      signal?.throwIfAborted();
      const item=items[i];
      if(item.role!=='assistant'||item.readWarning||!item.id.startsWith(scope.desktopId+':')||!item.text.includes(']('))continue;
      const text=item.text.slice(0,Math.min(budget,131072));
      if(!/\.(?:png|jpe?g|webp|gif)\b/i.test(text))continue;
      budget-=text.length;
      const identity=JSON.stringify([sessionKey,scope.desktopId,scope.cwd,item.id]);
      const images:SessionImage[]=[];
      for(const [destination,url] of markdownImageDestinations(text)){
        signal?.throwIfAborted();
        if(!remaining)break;
        remaining--;
        const drive=process.platform==='win32'&&/^\/[a-z]:\//i.test(destination);
        const name=drive?destination.slice(1):destination;
        if(name.startsWith('//')||name.split('/').includes('..')||/[\\:]/.test(drive?name.slice(2):name))continue;
        const path=resolve(scope.cwd,name);
        const child=relative(scope.cwd,path);
        if(!child||isAbsolute(child)||child.split(sep).some(segment=>segment.startsWith('.')))continue;
        const source=localImageSource(path,item,images.length,url);
        if(!source)continue;
        const image=await this.register(identity,sessionKey,session.id,source,undefined,false,scope).catch(()=>undefined);
        if(image?.url)images.push(image);
      }
      if(images.length){items[i]={...item,images};changed=true;}
    }
    signal?.throwIfAborted();
    if(!changed)return detail;
    const active=this.managedScope(session.id);
    return active?.desktopId===scope.desktopId&&active.cwd===scope.cwd?{...detail,items}:detail;
  }

  async project<T extends {session:Pick<SessionDetail['session'],'id'|'provider'>;items:SessionItem[]}>(detail:T, application: string, defer=false,signal?:AbortSignal): Promise<Omit<T,'items'>&{items:SessionItem[]}> {
    // Only Codex live bodies have a completion notification that can replace
    // pending descriptors. Other applications retain ready image responses.
    defer = defer && application==='codex' && detail.session.provider==='codex';
    let remaining = 256;
    const projectItem = async (item: SessionItem): Promise<SessionItem> => {
      signal?.throwIfAborted();
      const { imageSources, activityItems, ...rest } = item;
      const output: SessionItem = rest;
      if (imageSources?.length) {
        const sources = imageSources.slice(0, Math.min(16, remaining));
        remaining -= sources.length;
        output.images = [];
        // Sequential reads keep decoding memory bounded to one source image.
        for (const source of sources) {
          signal?.throwIfAborted();
          if (source.encoding === 'codex-history-image' && (application !== 'codex' || detail.session.provider !== 'codex'
            || !validLocator(source.locator) || (source.locator.threadId !== detail.session.id && source.inheritedForThreadId !== detail.session.id)
            || source.locator.turnId !== item.turnId || source.locator.itemId !== item.id
            || (source.locator.kind==='generated' ? item.kind!=='imageGeneration'||item.role!=='tool' : item.role!=='user'||item.kind!=='userMessage'))) {
            output.images.push({ id: source.id, name: source.name.slice(0, 240), unavailable: true });
          } else output.images.push(await this.register(JSON.stringify([application, detail.session.id, item.turnId, item.id]),JSON.stringify([application,detail.session.id]),application==='codex'&&detail.session.provider==='codex'?detail.session.id:null, source, item.revision, defer));
        }
        if (sources.length < imageSources.length) output.hasUnshownAttachments = true;
      }
      if (activityItems) {
        output.activityItems = [];
        for (const child of activityItems) output.activityItems.push(await projectItem(child));
      }
      return output;
    };
    const items: SessionItem[] = [];
    for (const item of detail.items) items.push(await projectItem(item));
    return { ...detail, items };
  }

  /** Receiver-owned projection identity, not a caller-provided thread claim. */
  owner(token:string):string|null {this.prune();return /^[A-Za-z0-9_-]{43}$/.test(token)?this.records.get(token)?.threadId??null:null;}

  location(threadId:string,token:string,application='codex'):string|null|undefined {
    this.prune();
    const record=this.records.get(token);
    if(!record||record.sessionKey!==JSON.stringify([application,threadId])||!this.authorized(record))return undefined;
    return record.encoding||record.locator?null:record.path;
  }

  async read(token: string, threadId?:string): Promise<(ImageData & { name:string; sourcePath?: string }) | undefined> {
    this.prune();
    const record = /^[A-Za-z0-9_-]{43}$/.test(token) ? this.records.get(token) : undefined;
    if (!record || (threadId!==undefined && record.threadId!==threadId)||!this.authorized(record)) return;
    if(record.managed&&(!await this.verifyScope(true)||!this.authorized(record)))return;
    const image = await this.reader.read(record, true, record.fingerprint);
    if (!image) {
      this.records.delete(token);
      for (const [key, value] of this.validated) if (value.token === token) this.validated.delete(key);
    }
    // Only actual image files can be watched for updates. Native JSON/SQLite
    // image carriers must never be passed to the document importer as files.
    return image&&this.authorized(record) ? { ...image, name:record.name, ...(!record.encoding ? { sourcePath: image.path } : {}) } : undefined;
  }
}
