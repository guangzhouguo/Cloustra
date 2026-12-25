import {privatePath,syncDirectory} from '../shared/private-files.mjs';
import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { ACCOUNT_HOST_GRANT_MS } from '../shared/accounts.js';
import { validPublicPassword } from '../shared/public-password.js';
import type { IncomingMessage } from 'node:http';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { MobileRequest } from './mobile-access.js';

const INVITE_LIFETIME = 5 * 60 * 1000;
const PAIR_WINDOW = 60 * 1000;
const MAX_PAIR_ATTEMPTS = 10;
const MAX_STATE_BYTES = 256 * 1024;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const PUBLIC_SESSION_COOKIE = '__Host-butler-public';
export const PAIRED_ROOM_SESSION_COOKIE = '__Host-butler-paired-room';
export interface PublicDevice { id: string; deviceName: string; expiresAt: string | null }
export interface PublicSession extends PublicDevice { csrfToken: string; pairedRoom?: PairedRoomScope }
export class PublicAccessError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message); this.name = 'PublicAccessError';
  }
}

// Only the dedicated listener marks these exact request objects. No HTTP header,
// loopback address, object property, or copied request can confer this capability.
const publicRequests = new WeakSet<IncomingMessage>();
export function markPublicRequest(request: IncomingMessage): void { publicRequests.add(request); }
export function isPublicRequest(request: IncomingMessage): boolean { return publicRequests.has(request); }

function canonicalOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (value.length > 300 || url.protocol !== 'https:' || !url.hostname || url.username || url.password || value !== url.origin) throw new Error('invalid origin');
    return url.origin;
  } catch { throw new PublicAccessError('公网入口必须是完整的 HTTPS 来源地址，不含路径或账户信息。', 400, 'INVALID_PUBLIC_ORIGIN'); }
}
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const deviceNameSchema = z.string().min(1).max(80).refine(value => value.trim() === value && !/[\x00-\x1f\x7f]/.test(value));
const pairedRoomIdentityFields={ownerAccountId:z.string().uuid(),sourceHostId:z.string().uuid(),targetHostId:z.string().uuid(),sourcePairingHash:digestSchema};
export const pairedRoomIdentitySchema=z.object(pairedRoomIdentityFields).strict().refine(value=>value.sourceHostId.toLowerCase()!==value.targetHostId.toLowerCase(),'Source and target must differ');
export const pairedRoomGrantSchema=z.object({...pairedRoomIdentityFields,deviceName:deviceNameSchema}).strict().refine(value=>value.sourceHostId.toLowerCase()!==value.targetHostId.toLowerCase(),'Source and target must differ');
export const pairedRoomRevokeSchema=z.object({...pairedRoomIdentityFields,token:z.string().regex(tokenPattern).optional()}).strict().refine(value=>value.sourceHostId.toLowerCase()!==value.targetHostId.toLowerCase(),'Source and target must differ');
export type PairedRoomIdentity=z.infer<typeof pairedRoomIdentitySchema>;
export type PairedRoomScope=PairedRoomIdentity&{kind:'paired-room'};
type PairedRoomSession={id:string;deviceName:string;expiresAt:string;tokenHash:string;nonce:string;pairedRoom:PairedRoomScope};
const PAIRED_ROOM_LIFETIME=120_000;
const MAX_PAIRED_ROOM_GRANTS=256;
const sessionSchema = z.object({ id: z.string().uuid(), deviceName: deviceNameSchema, expiresAt: z.string().datetime().nullable(), tokenHash: digestSchema }).strict();
const stateSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]), origin: z.string().max(300), csrfSecret: digestSchema,
  invite: z.object({ tokenHash: digestSchema, expiresAt: z.string().datetime() }).strict().nullable(),
  pairRate: z.object({ startedAt: z.string().datetime(), attempts: z.number().int().min(0).max(MAX_PAIR_ATTEMPTS) }).strict().nullable(),
  password: z.object({ salt: digestSchema, key: digestSchema }).strict().nullable().optional(),
  // Accept the retired retry counter so existing credentials and device grants
  // remain readable. It no longer controls password verification.
  passwordRate: z.object({ startedAt: z.string().datetime(), attempts: z.number().int().min(0).max(5) }).strict().nullable().optional(),
  sessions: z.array(sessionSchema).max(32),
}).strict().superRefine((state, context) => {
  if (state.version === 1 && state.sessions.some(item => item.expiresAt === null)) context.addIssue({ code: 'custom', message: 'Legacy sessions require expiry.' });
  if (new Set(state.sessions.map(item => item.id)).size !== state.sessions.length || new Set(state.sessions.map(item => item.tokenHash)).size !== state.sessions.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate public sessions.' });
  }
});
type PublicState = z.infer<typeof stateSchema>;
function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function passwordKey(value: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => scrypt(value, salt, 32, (error, key) => error ? reject(error) : resolve(key.toString('hex'))));
}
function equalHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex'), b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
function publicDevice(session: PublicState['sessions'][number]): PublicDevice {
  return { id: session.id, deviceName: session.deviceName, expiresAt: session.expiresAt };
}
function activeSession(session: PublicDevice, now: number): boolean {
  return session.expiresAt === null || Date.parse(session.expiresAt) > now;
}
function publicSession(state: PublicState, session: PublicState['sessions'][number]): PublicSession {
  // The derivation key is private server state, not a browser credential. Neither
  // the session bearer token nor its derived CSRF token is stored in plaintext.
  const csrfToken = createHmac('sha256', Buffer.from(state.csrfSecret, 'hex'))
    .update(`butler-public-csrf-v1\0${state.origin}\0${session.id}\0${session.tokenHash}`).digest('base64url');
  return { ...publicDevice(session), csrfToken };
}
function parseToken(header: string | undefined,cookieName=PUBLIC_SESSION_COOKIE): string | null {
  if (typeof header !== 'string' || header.length > 8192) return null;
  const matches = header.split(';').map(value => value.trim()).filter(value => value.split('=', 1)[0] === cookieName);
  if (matches.length !== 1) return null;
  const token = matches[0].slice(cookieName.length + 1);
  return tokenPattern.test(token) ? token : null;
}
export function publicSessionCookie(token: string): string {
  if (!tokenPattern.test(token)) throw new PublicAccessError('公网会话格式不正确。', 400, 'INVALID_PUBLIC_SESSION');
  // Browsers cap persistent cookies; renew on foreground checks and bootstrap.
  // Device authorization itself remains valid until explicitly revoked.
  return `${PUBLIC_SESSION_COOKIE}=${token}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict`;
}
export function clearPublicSessionCookie(): string {
  return `${PUBLIC_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

/** One process owns this file under the existing Butler instance lock. */
export class PublicAccess {
  readonly origin: string;
  readonly basePath: string;
  readonly host: string;
  private readonly dataDir: string;
  private readonly filename: string;
  private readonly now: () => number;
  private passwordChange = 0;
  private readonly monotonicNow: () => number;
  private accountSessions = new Map<string, {id:string;deviceName:string;expiresAt:string;tokenHash:string;deadline:number}>();
  private pairedRoomSessions = new Map<string, PairedRoomSession>();

  constructor(options: { dataDir: string; origin: string; basePath?:string; now?: () => number; monotonicNow?: () => number }) {
    this.origin = canonicalOrigin(options.origin);
    this.basePath=options.basePath??'';
    if(this.basePath&&!/^\/computers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(this.basePath))throw new Error('Invalid computer scope');
    this.host = new URL(this.origin).host;
    this.dataDir = resolve(options.dataDir);
    this.filename = join(this.dataDir, 'public-access.json');
    this.now = options.now ?? Date.now;
    this.monotonicNow = options.monotonicNow ?? (()=>performance.now());
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const previous = this.readState();
    if (previous === null) this.writeState({
      version: 2, origin: this.origin, csrfSecret: randomBytes(32).toString('hex'), invite: null, pairRate: null, sessions: [],
    });
    else if (previous.version === 1 || previous.passwordRate) this.writeState({
      ...previous, version: 2, passwordRate: null,
      sessions: previous.version === 1 ? previous.sessions.filter(item => activeSession(item, this.now())).map(item => ({ ...item, expiresAt: null })) : previous.sessions,
    });
  }

  private unavailable(): PublicAccessError {
    return new PublicAccessError('公网连接数据无法安全读取，请在主机上检查入口设置。', 503, 'PUBLIC_STATE_UNAVAILABLE');
  }
  private assertDirectory(): void {
    try {
      const info = lstatSync(this.dataDir);
      if (!info.isDirectory() || info.isSymbolicLink() || !privatePath(this.dataDir, info)) throw new Error('unsafe directory');
    } catch { throw this.unavailable(); }
  }
  private readState(): PublicState | null {
    this.assertDirectory();
    let fd: number;
    try { fd = openSync(this.filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw this.unavailable();
    }
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_STATE_BYTES || !privatePath(this.filename, info)) throw new Error('unsafe state');
      const state = stateSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
      if (state.origin !== this.origin) throw new Error('origin changed');
      return state;
    } catch { throw this.unavailable(); }
    finally { closeSync(fd); }
  }
  private state(): PublicState {
    const state = this.readState();
    if (!state) throw this.unavailable();
    return state;
  }
  private writeState(state: PublicState): void {
    this.assertDirectory();
    const contents = JSON.stringify(stateSchema.parse(state));
    if (Buffer.byteLength(contents) > MAX_STATE_BYTES) throw this.unavailable();
    const temporary = join(this.dataDir, `.public-access-${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
      fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, contents, 'utf8'); fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temporary, this.filename);
      syncDirectory(this.dataDir);
    } catch { throw new PublicAccessError('公网连接设置未能保存，请重试。', 503, 'PUBLIC_STATE_UNAVAILABLE'); }
    finally {
      if (fd !== undefined) closeSync(fd);
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }

  classify(request: MobileRequest): 'public' | 'denied' {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.remoteAddress ?? '') || request.host !== this.host) return 'denied';
    if (Object.keys(request.headers).some(name => name.toLowerCase().startsWith('tailscale-'))) return 'denied';
    if (request.websocket && request.method !== 'GET') return 'denied';
    if (request.origin !== undefined && request.origin !== this.origin) return 'denied';
    if ((request.websocket || !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) && request.origin !== this.origin) return 'denied';
    try { this.state(); } catch { return 'denied'; }
    return 'public';
  }

  createInvite(): { token: string; expiresAt: string; url: string } {
    const state = this.state();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(this.now() + INVITE_LIFETIME).toISOString();
    state.invite = { tokenHash: hash(token), expiresAt };
    this.writeState(state);
    return { token, expiresAt, url: `${this.origin}${this.basePath}/#invite=${token}` };
  }

  passwordStatus(): { passwordEnabled: boolean } { return { passwordEnabled: !!this.state().password }; }

  async setPassword(password: string | null): Promise<{ passwordEnabled: boolean }> {
    if (password !== null && !validPublicPassword(password)) throw new PublicAccessError('连接密码不能为空，且不能包含换行或控制字符。', 400, 'INVALID_PUBLIC_PASSWORD');
    const change = ++this.passwordChange;
    const salt = randomBytes(32).toString('hex');
    const verifier = password === null ? null : { salt, key: await passwordKey(password, salt) };
    if (change !== this.passwordChange) throw new PublicAccessError('密码设置已变化，请刷新状态。', 409, 'PUBLIC_PASSWORD_CHANGED');
    // Re-read after hashing: never overwrite a concurrently paired/revoked device.
    const state = this.state(); state.password = verifier; state.passwordRate = null;
    this.writeState(state);
    return { passwordEnabled: !!verifier };
  }

  async pairWithPassword(password: string, deviceName = '新设备'): Promise<{ token: string; session: PublicSession }> {
    const verifier = this.state().password;
    if (!verifier) throw new PublicAccessError('尚未启用连接密码，请在主机的公网连接设置中设置，或使用一次性邀请。', 409, 'PUBLIC_PASSWORD_DISABLED');
    const name = deviceNameSchema.safeParse(typeof deviceName === 'string' ? deviceName.trim() : deviceName);
    if (!name.success) throw new PublicAccessError('请填写 1 至 80 字的设备名称。', 400, 'INVALID_DEVICE_NAME');
    if (!validPublicPassword(password) || !equalHash(await passwordKey(password, verifier.salt), verifier.key)) throw new PublicAccessError('连接密码不正确，请重试。', 400, 'PUBLIC_PASSWORD_INVALID');
    const current = this.state();
    if (current.password?.salt !== verifier.salt || current.password.key !== verifier.key) throw new PublicAccessError('连接密码已更改或停用，请重新连接。', 409, 'PUBLIC_PASSWORD_CHANGED');
    return this.addSession(current, name.data);
  }

  pair(token: string, deviceName = '我的设备'): { token: string; session: PublicSession } {
    const state = this.state(), now = this.now();
    if (!state.pairRate || now >= Date.parse(state.pairRate.startedAt) + PAIR_WINDOW) {
      state.pairRate = { startedAt: new Date(now).toISOString(), attempts: 0 };
    }
    if (state.pairRate.attempts >= MAX_PAIR_ATTEMPTS) throw new PublicAccessError('邀请验证请求过多，请稍后重试。', 429, 'PUBLIC_PAIR_RATE_LIMIT');
    state.pairRate.attempts++;
    // Count every submission, including malformed names/tokens, across restarts.
    this.writeState(state);
    const name = typeof deviceName === 'string' ? deviceName.trim() : deviceName;
    const parsedName = deviceNameSchema.safeParse(name);
    if (!parsedName.success) throw new PublicAccessError('请填写 1 至 80 字的设备名称。', 400, 'INVALID_DEVICE_NAME');
    if (!state.invite) throw new PublicAccessError('请在主机上生成新的设备邀请。', 410, 'PUBLIC_INVITE_REQUIRED');
    if (Date.parse(state.invite.expiresAt) <= now) {
      state.invite = null; this.writeState(state);
      throw new PublicAccessError('设备邀请已过期，请在主机上生成新邀请。', 410, 'PUBLIC_INVITE_EXPIRED');
    }
    if (typeof token !== 'string' || !tokenPattern.test(token) || !equalHash(hash(token), state.invite.tokenHash)) {
      throw new PublicAccessError('设备邀请无效，请使用主机提供的完整邀请链接。', 400, 'PUBLIC_INVITE_INVALID');
    }
    state.invite = null;
    return this.addSession(state, parsedName.data);
  }

  private addSession(state: PublicState, deviceName: string): { token: string; session: PublicSession } {
    state.sessions = state.sessions.filter(item => activeSession(item, this.now()));
    if (state.sessions.length >= 32) throw new PublicAccessError('已配对设备数量已达上限，请先移除旧设备。', 409, 'DEVICE_LIMIT');
    const sessionToken = randomBytes(32).toString('base64url');
    const session = { id: randomUUID(), deviceName, expiresAt: null, tokenHash: hash(sessionToken) };
    state.sessions.push(session);
    this.writeState(state);
    return { token: sessionToken, session: publicSession(state, session) };
  }

  /** Gateway grants are renewable, expiring public principals, never legacy pairings.
   * Deterministic derivation preserves receipt/upload ownership after a host restart. */
  accountGrant(input:{accountId:string;sessionId:string;deviceName:string}) {
    const identity=z.object({accountId:z.string().uuid(),sessionId:z.string().uuid(),deviceName:deviceNameSchema}).strict().parse(input);
    const start=this.monotonicNow();
    for(const [key,item] of this.accountSessions)if(item.deadline<=start)this.accountSessions.delete(key);
    const state=this.state(),key=identity.accountId+':'+identity.sessionId;
    if(!this.accountSessions.has(key)&&this.accountSessions.size>=256)throw new PublicAccessError('帐号连接数量已达上限。',429,'ACCOUNT_GRANT_LIMIT');
    const digest=createHmac('sha256',state.csrfSecret).update('cloustra-account-host-v1\0'+this.origin+this.basePath+'\0'+key).digest();
    const hex=hash('principal:'+digest.toString('hex'));
    const id=`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
    // The absolute timestamp is for older gateways and display only.
    const expiresAt=this.now()+ACCOUNT_HOST_GRANT_MS,token=digest.toString('base64url');
    const session={id,deviceName:identity.deviceName,expiresAt:new Date(expiresAt).toISOString(),tokenHash:hash(token),deadline:start+ACCOUNT_HOST_GRANT_MS};
    this.accountSessions.set(key,session);
    return {token,session:publicSession(state,session),expiresAt,ttlMs:ACCOUNT_HOST_GRANT_MS};
  }
  revokeAccountGrant(input:{accountId:string;sessionId:string}) {this.accountSessions.delete(input.accountId+':'+input.sessionId);}
  /** Only connector-issued account grants identify a cloud account. Legacy pairings have no account namespace. */
  accountIdentity(id:string|undefined):{accountId:string;sessionId:string}|null {
    for(const [key,grant] of this.accountSessions)if(grant.id===id&&grant.deadline>this.monotonicNow()){
      const [accountId,sessionId]=key.split(':');return {accountId,sessionId};
    }
    return null;
  }
  private accountSession(matches:(session:{id:string;tokenHash:string})=>boolean){
    const now=this.monotonicNow();
    for(const item of this.accountSessions.values())if(item.deadline>now&&matches(item))return item;
    return null;
  }

  private pairedRoomKey(identity:PairedRoomIdentity){
    if(this.basePath!==`/computers/${identity.targetHostId}`)throw new PublicAccessError('协作授权目标与本机不符。',403,'PAIRED_ROOM_TARGET_MISMATCH');
    return JSON.stringify([identity.ownerAccountId,identity.sourceHostId,identity.targetHostId,identity.sourcePairingHash]);
  }
  private prunePairedRoomGrants(){for(const [key,item] of this.pairedRoomSessions)if(!activeSession(item,this.now()))this.pairedRoomSessions.delete(key);}
  private scopedPairedRoomSession(item:PairedRoomSession):PublicSession&{pairedRoom:PairedRoomScope}{return {...publicSession(this.state(),item),pairedRoom:{...item.pairedRoom}};}

  /** Only the connector-authenticated room grant handler may issue these after
   * cloud ownership/pairing validation. They are deliberately absent from every
   * ordinary public/mobile/account authentication lookup and persisted pairing. */
  pairedRoomGrant(input:z.infer<typeof pairedRoomGrantSchema>):{token:string;expiresAt:number}{
    const {deviceName,...identity}=pairedRoomGrantSchema.parse(input),key=this.pairedRoomKey(identity);
    this.prunePairedRoomGrants();
    const previous=this.pairedRoomSessions.get(key);
    if(!previous&&this.pairedRoomSessions.size>=MAX_PAIRED_ROOM_GRANTS)throw new PublicAccessError('协作房间授权数量已达上限。',429,'PAIRED_ROOM_GRANT_LIMIT');
    const state=this.state(),binding=JSON.stringify([this.origin,this.basePath,key]),secret=Buffer.from(state.csrfSecret,'hex');
    const hex=createHmac('sha256',secret).update('cloustra-paired-room-principal-v1\0'+binding).digest('hex');
    const id=`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
    // An active renewal is stable. Revocation, expiry or restart drops the nonce,
    // so a later grant cannot revive an old bearer token for this stable ID.
    const nonce=previous?.nonce??randomBytes(32).toString('hex');
    const token=createHmac('sha256',secret).update('cloustra-paired-room-token-v1\0'+binding+'\0'+nonce).digest('base64url');
    const expiresAt=this.now()+PAIRED_ROOM_LIFETIME;
    this.pairedRoomSessions.set(key,{id,deviceName,expiresAt:new Date(expiresAt).toISOString(),tokenHash:hash(token),nonce,pairedRoom:{kind:'paired-room',...identity}});
    return {token,expiresAt};
  }
  revokePairedRoomGrant(input:PairedRoomIdentity,expectedToken?:string):void{
    const key=this.pairedRoomKey(pairedRoomIdentitySchema.parse(input)),item=this.pairedRoomSessions.get(key);
    if(expectedToken!==undefined&&(!tokenPattern.test(expectedToken)||!item||!equalHash(item.tokenHash,hash(expectedToken))))return;
    this.pairedRoomSessions.delete(key);
  }
  /** Receiver policy must authorize this exact scope before dispatching a route. */
  getPairedRoomSession(cookieHeader:string|undefined):(PublicSession&{pairedRoom:PairedRoomScope})|null{
    const token=parseToken(cookieHeader,PAIRED_ROOM_SESSION_COOKIE);if(!token)return null;
    this.prunePairedRoomGrants();const tokenHash=hash(token);
    const item=[...this.pairedRoomSessions.values()].find(item=>equalHash(item.tokenHash,tokenHash));
    return item?this.scopedPairedRoomSession(item):null;
  }
  getActivePairedRoomSession(id:string,expectedCsrfToken?:string):(PublicSession&{pairedRoom:PairedRoomScope})|null{
    this.prunePairedRoomGrants();const item=[...this.pairedRoomSessions.values()].find(item=>item.id===id);
    if(!item)return null;const session=this.scopedPairedRoomSession(item);
    return expectedCsrfToken!==undefined&&!equalHash(hash(expectedCsrfToken),hash(session.csrfToken))?null:session;
  }

  getSession(cookieHeader: string | undefined): PublicSession | null {
    const token = parseToken(cookieHeader);
    if (!token) return null;
    const state = this.state(), tokenHash = hash(token);
    const session = state.sessions.find(item => equalHash(item.tokenHash, tokenHash) && activeSession(item, this.now()))
      ?? this.accountSession(item=>equalHash(item.tokenHash,tokenHash));
    return session ? publicSession(state, session) : null;
  }
  renewSessionCookie(cookieHeader: string | undefined): string | null {
    const token = parseToken(cookieHeader);
    return token && this.getSession(cookieHeader) ? publicSessionCookie(token) : null;
  }
  cloudDevices(): {id: string; deviceName: string; tokenHash: string}[] {
    return this.state().sessions.filter(item => activeSession(item, this.now())).map(({id,deviceName,tokenHash}) => ({id,deviceName,tokenHash}));
  }
  listDevices(): PublicDevice[] {
    return this.state().sessions.filter(item => activeSession(item, this.now())).map(publicDevice);
  }
  getActiveSession(id: string): PublicSession | null {
    const state=this.state();
    const session=state.sessions.find(item=>item.id===id&&activeSession(item,this.now()))??this.accountSession(item=>item.id===id);
    return session?publicSession(state,session):null;
  }
  isSessionValid(id: string): boolean {
    return !!this.getActiveSession(id);
  }
  revoke(id: string): void {
    const state = this.state(), sessions = state.sessions.filter(item => item.id !== id);
    if (sessions.length === state.sessions.length) return;
    state.sessions = sessions; this.writeState(state);
  }
}
