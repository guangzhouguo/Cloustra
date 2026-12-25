import {privatePath,syncDirectory} from '../shared/private-files.mjs';
import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { isAllowedHost, isAllowedOrigin } from './security.js';

const PAIR_LIFETIME = 5 * 60 * 1000;
const FIXED_PAIR_LOCK_LIFETIME = 15 * 60 * 1000;
const SESSION_LIFETIME = 30 * 24 * 60 * 60 * 1000;
const MAX_STATE_BYTES = 256 * 1024;
export const MOBILE_SESSION_COOKIE = '__Host-butler-session';

export interface MobileRemoteConfig { host: string; ownerLogin: string }
export interface MobileSession { id: string; deviceName: string; expiresAt: string }
export interface MobileRequest {
  host?: string;
  origin?: string;
  remoteAddress?: string;
  headers: Record<string, string | string[] | undefined>;
  method: string;
  websocket?: boolean;
}
export type MobileRequestKind = 'local' | 'remote' | 'denied';

export class MobileAccessError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message); this.name = 'MobileAccessError';
  }
}

const hostSchema = z.string().max(259)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net(?::[1-9]\d{0,4})?$/)
  .refine(value => {
    const [hostname, port] = value.split(':');
    return hostname.length <= 253 && (port === undefined || Number(port) <= 65535);
  })
  .transform(value => value.endsWith(':443') ? value.slice(0, -4) : value);
const configSchema = z.object({
  host: hostSchema,
  ownerLogin: z.string().min(1).max(254).refine(value => !/[\s\x00-\x1f\x7f,;]/.test(value)),
}).strict();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const deviceNameSchema = z.string().min(1).max(80).refine(value => value.trim() === value && !/[\x00-\x1f\x7f]/.test(value));
const sessionSchema = z.object({
  id: z.string().uuid(), deviceName: deviceNameSchema, expiresAt: z.string().datetime(), tokenHash: digestSchema,
}).strict();
const stateSchema = z.object({
  version: z.literal(1),
  config: configSchema.nullable(),
  pairing: z.object({ salt: z.string().regex(/^[a-f0-9]{32}$/), hash: digestSchema, expiresAt: z.string().datetime(), attempts: z.number().int().min(0).max(5) }).strict().nullable(),
  fixedPairing: z.object({ salt: z.string().regex(/^[a-f0-9]{32}$/), hash: digestSchema,
    attempts: z.number().int().min(0).max(5), lockedUntil: z.string().datetime().nullable(),
  }).strict().nullable().optional(),
  sessions: z.array(sessionSchema).max(32),
}).strict().superRefine((state, context) => {
  if (!state.config && (state.pairing || state.fixedPairing || state.sessions.length)) context.addIssue({ code: 'custom', message: 'Disabled mobile access cannot retain sessions.' });
  if (state.fixedPairing && (state.fixedPairing.attempts === 5) !== (state.fixedPairing.lockedUntil !== null)) {
    context.addIssue({ code: 'custom', message: 'Fixed pairing lock state is inconsistent.' });
  }
  if (new Set(state.sessions.map(item => item.id)).size !== state.sessions.length || new Set(state.sessions.map(item => item.tokenHash)).size !== state.sessions.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate sessions.' });
  }
});
type MobileState = z.infer<typeof stateSchema>;

function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function fixedHash(code: string, salt: string): string { return scryptSync(code, salt, 32).toString('hex'); }
function validFixedCode(code: unknown): code is string {
  return typeof code === 'string' && (code.length === 6 || code.length === 8) && !/[^0-9]/u.test(code);
}
function equalHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex'); const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
function publicSession(session: MobileState['sessions'][number]): MobileSession {
  return { id: session.id, deviceName: session.deviceName, expiresAt: session.expiresAt };
}
function loopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
function isProxyHeader(name: string): boolean {
  const key = name.toLowerCase();
  return key.startsWith('tailscale-') || key.startsWith('x-forwarded-') || key === 'forwarded';
}
function singletonHeader(headers: MobileRequest['headers'], name: string): string | undefined {
  const matches = Object.entries(headers).filter(([key]) => key.toLowerCase() === name);
  return matches.length === 1 && typeof matches[0][1] === 'string' ? matches[0][1] : undefined;
}
function parseToken(cookieHeader: string | undefined): string | null {
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 8192) return null;
  const matches = cookieHeader.split(';').map(value => value.trim()).filter(value => value.split('=', 1)[0] === MOBILE_SESSION_COOKIE);
  if (matches.length !== 1) return null;
  const token = matches[0].slice(MOBILE_SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export function mobileSessionCookie(token: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new MobileAccessError('手机会话格式不正确。', 400, 'INVALID_SESSION');
  return `${MOBILE_SESSION_COOKIE}=${token}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`;
}
export function clearMobileSessionCookie(): string {
  return `${MOBILE_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

/** One server owns this file under the existing Butler instance lock. */
export class MobileAccess {
  private readonly dataDir: string;
  private readonly filename: string;
  private readonly now: () => number;

  constructor(options: { dataDir: string; now?: () => number }) {
    this.dataDir = resolve(options.dataDir);
    this.filename = join(this.dataDir, 'mobile-access.json');
    this.now = options.now ?? Date.now;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.readState();
  }

  private assertDirectory(): void {
    const info = lstatSync(this.dataDir);
    if (!info.isDirectory() || info.isSymbolicLink() || !privatePath(this.dataDir, info)) {
      throw new MobileAccessError('手机连接数据目录权限不正确。', 503, 'MOBILE_STATE_UNAVAILABLE');
    }
  }

  private readState(): MobileState {
    this.assertDirectory();
    let fd: number;
    try { fd = openSync(this.filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, config: null, pairing: null, sessions: [] };
      throw new MobileAccessError('手机连接数据无法安全读取。', 503, 'MOBILE_STATE_UNAVAILABLE');
    }
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_STATE_BYTES || !privatePath(this.filename, info)) throw new Error('unsafe state');
      return stateSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
    } catch {
      throw new MobileAccessError('手机连接数据无效，请在主机上检查连接设置。', 503, 'MOBILE_STATE_UNAVAILABLE');
    } finally { closeSync(fd); }
  }

  private writeState(state: MobileState): void {
    this.assertDirectory();
    const contents = JSON.stringify(stateSchema.parse(state));
    if (Buffer.byteLength(contents) > MAX_STATE_BYTES) throw new MobileAccessError('手机连接数据过大。', 503, 'MOBILE_STATE_UNAVAILABLE');
    const temporary = join(this.dataDir, `.mobile-access-${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
      fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, contents, 'utf8'); fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temporary, this.filename);
      syncDirectory(this.dataDir);
    } catch {
      throw new MobileAccessError('手机连接设置未能保存，请重试。', 503, 'MOBILE_STATE_UNAVAILABLE');
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }

  configure(config: MobileRemoteConfig | null): void {
    const parsed = config === null ? null : configSchema.safeParse(config);
    if (parsed !== null && !parsed.success) throw new MobileAccessError('手机连接地址或账户格式不正确。', 400, 'INVALID_MOBILE_CONFIG');
    const value = parsed === null ? null : parsed.data;
    const state = this.readState();
    if (state.config?.host === value?.host && state.config?.ownerLogin === value?.ownerLogin) return;
    this.writeState({ version: 1, config: value, pairing: null, fixedPairing: null, sessions: [] });
  }

  remoteConfig(): MobileRemoteConfig | null { return this.readState().config; }

  pairingStatus(): { fixedCodeEnabled: boolean } {
    return { fixedCodeEnabled: !!this.readState().fixedPairing };
  }

  setFixedCode(code: string | null): { fixedCodeEnabled: boolean } {
    if (code !== null && !validFixedCode(code)) throw new MobileAccessError('固定配对码须为 6 或 8 位数字。', 400, 'INVALID_PAIR_CODE');
    const state = this.readState();
    if (code !== null && !state.config) throw new MobileAccessError('请先在主机上启用手机连接。', 409, 'MOBILE_DISABLED');
    if (code === null) state.fixedPairing = null;
    else {
      const salt = randomBytes(16).toString('hex');
      state.fixedPairing = { salt, hash: fixedHash(code, salt), attempts: 0, lockedUntil: null };
    }
    this.writeState(state);
    return { fixedCodeEnabled: code !== null };
  }

  classify(request: MobileRequest): MobileRequestKind {
    if (!loopback(request.remoteAddress)) return 'denied';
    if (isAllowedHost(request.host)) {
      return !Object.keys(request.headers).some(isProxyHeader) && isAllowedOrigin(request.origin, request.host) ? 'local' : 'denied';
    }
    let config: MobileRemoteConfig | null;
    try { config = this.remoteConfig(); } catch { return 'denied'; }
    if (!config || request.host !== config.host || singletonHeader(request.headers, 'tailscale-user-login') !== config.ownerLogin) return 'denied';
    if (request.websocket && request.method !== 'GET') return 'denied';
    const expectedOrigin = `https://${config.host}`;
    const originRequired = request.websocket || !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (request.origin !== undefined && request.origin !== expectedOrigin) return 'denied';
    if (originRequired && request.origin !== expectedOrigin) return 'denied';
    return 'remote';
  }

  createCode(): { code: string; expiresAt: string } {
    const state = this.readState();
    if (!state.config) throw new MobileAccessError('请先在主机上启用手机连接。', 409, 'MOBILE_DISABLED');
    let code: string;
    do { code = String(randomInt(100000000)).padStart(8, '0'); } while (
      (state.pairing && equalHash(hash(`${state.pairing.salt}:${code}`), state.pairing.hash))
      || (state.fixedPairing && equalHash(fixedHash(code, state.fixedPairing.salt), state.fixedPairing.hash))
    );
    const salt = randomBytes(16).toString('hex');
    const expiresAt = new Date(this.now() + PAIR_LIFETIME).toISOString();
    state.pairing = { salt, hash: hash(`${salt}:${code}`), expiresAt, attempts: 0 };
    this.writeState(state);
    return { code, expiresAt };
  }

  pair(code: string, deviceName = '移动设备'): { token: string; session: MobileSession } {
    const name = typeof deviceName === 'string' ? deviceName.trim() : deviceName;
    const validatedName = deviceNameSchema.safeParse(name);
    if (!validatedName.success) throw new MobileAccessError('请填写 1 至 80 字的设备名称。', 400, 'INVALID_DEVICE_NAME');
    const state = this.readState();
    if (!state.config) throw new MobileAccessError('主机尚未启用手机连接。', 409, 'MOBILE_DISABLED');
    const pairing = state.pairing;
    const fixed = state.fixedPairing;
    let consumeOneTime = false;
    if (fixed) {
      // One shared gate covers every submitted format and both code kinds. Making
      // or expiring a one-time code cannot clear the permanent code's lock.
      if (fixed.lockedUntil !== null) {
        if (Date.parse(fixed.lockedUntil) > this.now()) throw new MobileAccessError('配对尝试过多，请在 15 分钟锁定期结束后重试。', 429, 'PAIR_CODE_LOCKED');
        fixed.attempts = 0; fixed.lockedUntil = null;
        this.writeState(state);
      }
      const activePairing = pairing && Date.parse(pairing.expiresAt) > this.now() ? pairing : null;
      if (pairing && !activePairing) state.pairing = null;
      consumeOneTime = !!activePairing && activePairing.attempts < 5 && typeof code === 'string' && /^\d{8}$/.test(code)
        && equalHash(hash(`${activePairing.salt}:${code}`), activePairing.hash);
      const fixedMatches = validFixedCode(code) && equalHash(fixedHash(code, fixed.salt), fixed.hash);
      if (!consumeOneTime && !fixedMatches) {
        fixed.attempts += 1;
        if (fixed.attempts >= 5) fixed.lockedUntil = new Date(this.now() + FIXED_PAIR_LOCK_LIFETIME).toISOString();
        if (activePairing && activePairing.attempts < 5) activePairing.attempts += 1;
        this.writeState(state);
        throw new MobileAccessError(fixed.lockedUntil ? '配对尝试过多，已锁定 15 分钟。' : '配对码不正确。', fixed.lockedUntil ? 429 : 400, fixed.lockedUntil ? 'PAIR_CODE_LOCKED' : 'PAIR_CODE_INVALID');
      }
      if (fixedMatches) { fixed.attempts = 0; fixed.lockedUntil = null; }
    } else {
      if (!pairing) throw new MobileAccessError('请在主机上获取新的配对码。', 410, 'PAIR_CODE_REQUIRED');
      if (Date.parse(pairing.expiresAt) <= this.now()) {
        state.pairing = null; this.writeState(state);
        throw new MobileAccessError('配对码已过期，请在主机上获取新的配对码。', 410, 'PAIR_CODE_EXPIRED');
      }
      if (pairing.attempts >= 5) throw new MobileAccessError('尝试次数已用完，请在主机上获取新的配对码。', 429, 'PAIR_CODE_LOCKED');
      if (typeof code !== 'string' || !/^\d{8}$/.test(code) || !equalHash(hash(`${pairing.salt}:${code}`), pairing.hash)) {
        pairing.attempts += 1; this.writeState(state);
        throw new MobileAccessError(pairing.attempts >= 5 ? '尝试次数已用完，请在主机上获取新的配对码。' : '配对码不正确。', pairing.attempts >= 5 ? 429 : 400, pairing.attempts >= 5 ? 'PAIR_CODE_LOCKED' : 'PAIR_CODE_INVALID');
      }
      consumeOneTime = true;
    }
    state.sessions = state.sessions.filter(session => Date.parse(session.expiresAt) > this.now());
    if (state.sessions.length >= 32) throw new MobileAccessError('已配对设备数量已达上限，请先在主机上移除旧设备。', 409, 'DEVICE_LIMIT');
    const token = randomBytes(32).toString('base64url');
    const session = { id: randomUUID(), deviceName: validatedName.data, expiresAt: new Date(this.now() + SESSION_LIFETIME).toISOString(), tokenHash: hash(token) };
    if (consumeOneTime) state.pairing = null;
    state.sessions.push(session); this.writeState(state);
    return { token, session: publicSession(session) };
  }

  getSession(cookieHeader: string | undefined): MobileSession | null {
    const token = parseToken(cookieHeader);
    if (!token) return null;
    const state = this.readState();
    if (!state.config) return null;
    const tokenHash = hash(token);
    const session = state.sessions.find(item => equalHash(item.tokenHash, tokenHash) && Date.parse(item.expiresAt) > this.now());
    return session ? publicSession(session) : null;
  }

  listDevices(): MobileSession[] {
    return this.readState().sessions.filter(item => Date.parse(item.expiresAt) > this.now()).map(publicSession);
  }

  isSessionValid(id: string): boolean {
    return this.readState().sessions.some(item => item.id === id && Date.parse(item.expiresAt) > this.now());
  }

  revoke(id: string): void {
    const state = this.readState();
    const sessions = state.sessions.filter(item => item.id !== id);
    if (sessions.length === state.sessions.length) return;
    state.sessions = sessions; this.writeState(state);
  }
}
