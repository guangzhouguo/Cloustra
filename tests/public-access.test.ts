import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { PublicAccess, PublicAccessError, PUBLIC_SESSION_COOKIE, clearPublicSessionCookie, publicSessionCookie, isPublicRequest, markPublicRequest } from '../src/server/public-access.js';
import type { MobileRequest } from '../src/server/mobile-access.js';

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const origin = 'https://butler.example';
const cookie = (token: string) => `__Host-butler-public=${token}`;
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'butler-public-')); directories.push(dataDir);
  let clock = Date.parse('2026-10-11T12:00:00.000Z');
  const now = () => clock;
  return { access: new PublicAccess({ dataDir, origin, now }), dataDir, now, advance: (ms: number) => { clock += ms; } };
}
function request(changes: Partial<MobileRequest> = {}): MobileRequest {
  return { host: 'butler.example', origin, remoteAddress: '127.0.0.1', headers: {}, method: 'GET', ...changes };
}

describe('public transport boundary', () => {
  it('only accepts the exact public host arriving through loopback and never classifies requests as local', () => {
    const { access } = fixture();
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(access.classify(request({ remoteAddress }))).toBe('public');
    for (const changes of [
      { host: '127.0.0.1:4317' }, { host: 'localhost:4317' }, { host: 'butler.example.evil.test' },
      { host: 'butler.example:444' }, { host: 'butler.example:443' }, { remoteAddress: '100.64.0.1' },
      { remoteAddress: undefined }, { host: undefined },
    ]) expect(access.classify(request(changes))).toBe('denied');
  });
  it('requires exact HTTPS Origin for writes and WebSockets, rejecting cross-origin reads too', () => {
    const { access } = fixture();
    expect(access.classify(request({ origin: undefined }))).toBe('public');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(access.classify(request({ method }))).toBe('public');
      for (const value of [undefined, 'null', 'http://butler.example', origin + '/', origin + '.evil.test']) {
        expect(access.classify(request({ method, origin: value }))).toBe('denied');
      }
    }
    expect(access.classify(request({ websocket: true }))).toBe('public');
    expect(access.classify(request({ websocket: true, origin: undefined }))).toBe('denied');
    expect(access.classify(request({ websocket: true, method: 'POST' }))).toBe('denied');
    expect(access.classify(request({ origin: 'https://evil.test' }))).toBe('denied');
  });
  it('does not use identity or forwarded headers to satisfy host, source, or origin checks', () => {
    const { access } = fixture();
    const headers = { 'tailscale-user-login': 'owner@example.com', 'x-forwarded-host': 'butler.example', 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' };
    expect(access.classify(request({ headers, host: 'localhost:4317' }))).toBe('denied');
    expect(access.classify(request({ headers, remoteAddress: '192.0.2.1' }))).toBe('denied');
    expect(access.classify(request({ headers, method: 'POST', origin: undefined }))).toBe('denied');
  });
  it('rejects Tailscale identity headers on the separate public transport', () => {
    const { access } = fixture();
    for (const name of ['tailscale-user-login', 'Tailscale-User-Name', 'tailscale-user-profile-pic']) {
      expect(access.classify(request({ headers: { [name]: 'injected identity' } }))).toBe('denied');
    }
    expect(access.classify(request({ headers: { 'x-forwarded-for': '198.51.100.2', 'x-forwarded-proto': 'https' } }))).toBe('public');
  });
  it('marks actual request objects internally, without accepting copied objects or client headers', () => {
    const req = new IncomingMessage(new Socket());
    req.headers['x-butler-public'] = 'true';
    expect(isPublicRequest(req)).toBe(false);
    markPublicRequest(req);
    expect(isPublicRequest(req)).toBe(true);
    const another = new IncomingMessage(new Socket());
    another.headers = { ...req.headers };
    expect(isPublicRequest(another)).toBe(false);
  });
  it('rejects non-origin configuration and supports a canonical HTTPS IP or custom port', () => {
    const { dataDir, now } = fixture();
    for (const invalid of ['http://butler.example', origin + '/', origin + '/path', origin + '?secret=x', 'https://user:pass@butler.example', 'not-a-url']) {
      expect(() => new PublicAccess({ dataDir, origin: invalid, now })).toThrow(PublicAccessError);
    }
    for (const value of ['https://124.222.223.85', 'https://butler.example:8443']) {
      const dir = mkdtempSync(join(tmpdir(), 'butler-public-origin-')); directories.push(dir);
      const access = new PublicAccess({ dataDir: dir, origin: value, now });
      expect(access.classify(request({ host: new URL(value).host, origin: value, method: 'POST' }))).toBe('public');
    }
  });
});

describe('public device pairing', () => {
  it('creates a short-lived high-entropy invitation and consumes it only once', () => {
    const { access } = fixture();
    const invite = access.createInvite();
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invite.expiresAt).toBe('2026-10-11T12:05:00.000Z');
    expect(new URL(invite.url).origin).toBe(origin);
    expect(new URL(invite.url).search).toBe('');
    expect(new URL(invite.url).hash).toBe(`#invite=${invite.token}`);
    const paired = access.pair(invite.token, '我的 iPhone');
    expect(paired.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(paired.token).not.toBe(invite.token);
    expect(access.getSession(cookie(paired.token))).toEqual(paired.session);
    expect(() => access.pair(invite.token)).toThrow(expect.objectContaining({ status: 410 }));
  });
  it('replaces an invitation and rejects expiry without affecting already paired devices', () => {
    const { access, advance } = fixture();
    const device = access.pair(access.createInvite().token);
    const first = access.createInvite();
    const second = access.createInvite();
    expect(() => access.pair(first.token)).toThrow(expect.objectContaining({ code: 'PUBLIC_INVITE_INVALID' }));
    advance(5 * 60 * 1000);
    expect(() => access.pair(second.token)).toThrow(expect.objectContaining({ status: 410, code: 'PUBLIC_INVITE_EXPIRED' }));
    expect(access.getSession(cookie(device.token))).toEqual(device.session);
  });
  it('persists only credential hashes and stable per-device CSRF across server restarts', () => {
    const { access, dataDir, now } = fixture();
    const invite = access.createInvite();
    expect(readFileSync(join(dataDir, 'public-access.json'), 'utf8')).not.toContain(invite.token);
    const device = access.pair(invite.token, 'first');
    const second = access.pair(access.createInvite().token, 'second');
    expect(device.session.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.session.csrfToken).not.toBe(device.session.csrfToken);
    const restarted = new PublicAccess({ dataDir, origin, now });
    expect(restarted.getSession(cookie(device.token))).toEqual(device.session);
    expect(restarted.getSession(cookie(second.token))).toEqual(second.session);
    const stored = readFileSync(join(dataDir, 'public-access.json'), 'utf8');
    for (const value of [invite.token, device.token, second.token, device.session.csrfToken]) expect(stored).not.toContain(value);
    expect(statSync(join(dataDir, 'public-access.json')).mode & 0o777).toBe(0o600);
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });
  it('keeps trusted devices across time and restarts until explicitly revoked', () => {
    const { access, advance } = fixture();
    const first = access.pair(access.createInvite().token, 'first');
    const second = access.pair(access.createInvite().token, 'second');
    expect(access.listDevices()).toEqual([
      { id: first.session.id, deviceName: 'first', expiresAt: null },
      { id: second.session.id, deviceName: 'second', expiresAt: null },
    ]);
    expect(access.isSessionValid(first.session.id)).toBe(true);
    access.revoke(first.session.id);
    expect(access.isSessionValid(first.session.id)).toBe(false);
    expect(access.getSession(cookie(first.token))).toBeNull();
    expect(access.getSession(cookie(second.token))).not.toBeNull();
    advance(5 * 365 * 24 * 60 * 60 * 1000);
    expect(access.isSessionValid(second.session.id)).toBe(true);
    expect(access.getSession(cookie(second.token))).toEqual(second.session);
    expect(access.listDevices()).toHaveLength(1);
    access.revoke(second.session.id);
    expect(access.getSession(cookie(second.token))).toBeNull();
    expect(access.listDevices()).toEqual([]);
  });
  it('migrates only still-valid legacy devices without reviving expired or revoked devices', () => {
    const { access, dataDir, now, advance } = fixture();
    const live = access.pair(access.createInvite().token, 'live');
    const expired = access.pair(access.createInvite().token, 'expired');
    const revoked = access.pair(access.createInvite().token, 'revoked');
    access.revoke(revoked.session.id);
    const file = join(dataDir, 'public-access.json');
    const legacy = JSON.parse(readFileSync(file, 'utf8'));
    legacy.version = 1;
    for (const session of legacy.sessions) session.expiresAt = new Date(now() + (session.id === live.session.id ? 86400000 : -1)).toISOString();
    writeFileSync(file, JSON.stringify(legacy));
    const upgraded = new PublicAccess({ dataDir, origin, now });
    expect(upgraded.listDevices()).toEqual([{ id: live.session.id, deviceName: 'live', expiresAt: null }]);
    expect(upgraded.getSession(cookie(live.token))?.csrfToken).toBe(live.session.csrfToken);
    expect(upgraded.getSession(cookie(expired.token))).toBeNull();
    expect(upgraded.getSession(cookie(revoked.token))).toBeNull();
    advance(5 * 365 * 86400000);
    expect(new PublicAccess({ dataDir, origin, now }).getSession(cookie(live.token))).not.toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(2);
  });
  it('renews browser cookie lifetime only for an authenticated, non-revoked device', () => {
    const { access, advance } = fixture();
    const device = access.pair(access.createInvite().token);
    advance(390 * 86400000);
    expect(access.renewSessionCookie(cookie(device.token))).toBe(publicSessionCookie(device.token));
    expect(access.renewSessionCookie(cookie('x'))).toBeNull();
    expect(access.renewSessionCookie(undefined)).toBeNull();
    access.revoke(device.session.id);
    expect(access.renewSessionCookie(cookie(device.token))).toBeNull();
  });
  it('rejects absent, duplicated, malformed or private-entry cookies', () => {
    const { access } = fixture();
    const paired = access.pair(access.createInvite().token);
    for (const value of [undefined, '', `__Host-butler-session=${paired.token}`, cookie('x'), `${cookie(paired.token)}; ${cookie(paired.token)}`, cookie(paired.token) + 'x', 'x'.repeat(8193)]) {
      expect(access.getSession(value)).toBeNull();
    }
    expect(access.getSession(`unrelated=x; ${cookie(paired.token)}; other=y`)).toEqual(paired.session);
  });
  it('keeps the pairing rate limit bounded across invite replacement and process restart', () => {
    const { access, dataDir, now, advance } = fixture();
    access.createInvite();
    for (let i = 0; i < 10; i++) expect(() => new PublicAccess({ dataDir, origin, now }).pair('incorrect')).toThrow(PublicAccessError);
    const invite = access.createInvite();
    expect(() => access.pair(invite.token)).toThrow(expect.objectContaining({ status: 429, code: 'PUBLIC_PAIR_RATE_LIMIT' }));
    advance(60 * 1000);
    expect(new PublicAccess({ dataDir, origin, now }).pair(invite.token).token).toBeTruthy();
  });
  it('validates device names without consuming a valid invite', () => {
    const { access } = fixture();
    const invite = access.createInvite();
    for (const name of ['', ' ', 'x'.repeat(81), 'bad\nname']) expect(() => access.pair(invite.token, name)).toThrow(expect.objectContaining({ status: 400 }));
    expect(access.pair(invite.token, '  iPhone  ').session.deviceName).toBe('iPhone');
  });
  it('bounds stored devices and permits another after revocation', () => {
    const { access, advance } = fixture();
    for (let i = 0; i < 32; i++) { access.pair(access.createInvite().token, `phone ${i}`); advance(60 * 1000); }
    const invite = access.createInvite();
    expect(() => access.pair(invite.token)).toThrow(expect.objectContaining({ status: 409, code: 'DEVICE_LIMIT' }));
    access.revoke(access.listDevices()[0].id);
    expect(access.pair(invite.token).session.id).toBeTruthy();
    expect(access.listDevices()).toHaveLength(32);
  });
  it('issues and clears the separate host-only secure HTTP-only cookie', () => {
    const { access } = fixture();
    const { token } = access.pair(access.createInvite().token);
    expect(PUBLIC_SESSION_COOKIE).toBe('__Host-butler-public');
    expect(publicSessionCookie(token)).toBe(`__Host-butler-public=${token}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict`);
    expect(clearPublicSessionCookie()).toBe('__Host-butler-public=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
    expect(() => publicSessionCookie('injected; Domain=evil.test')).toThrow(PublicAccessError);
  });
});

describe('password retry access', () => {
  it('accepts the correct password immediately after repeated incorrect attempts', async () => {
    const { access } = fixture();
    await access.setPassword('right password');
    const existing = await access.pairWithPassword('right password', 'existing phone');
    for (let attempt = 0; attempt < 8; attempt++) {
      await expect(access.pairWithPassword('wrong password')).rejects.toMatchObject({ status: 400, code: 'PUBLIC_PASSWORD_INVALID' });
    }
    const newDevice = await access.pairWithPassword('right password', 'another device');
    expect(access.getSession(cookie(newDevice.token))).toEqual(newDevice.session);
    expect(access.getSession(cookie(existing.token))).toEqual(existing.session);
    expect(access.listDevices()).toHaveLength(2);
  });

  it('ignores a persisted legacy password lock after restart without losing existing authorization', async () => {
    const { access, dataDir, now } = fixture();
    await access.setPassword('right password');
    const existing = await access.pairWithPassword('right password', 'existing phone');
    const file = join(dataDir, 'public-access.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    state.passwordRate = { startedAt: new Date(now()).toISOString(), attempts: 5 };
    writeFileSync(file, JSON.stringify(state));
    const restarted = new PublicAccess({ dataDir, origin, now });
    expect(restarted.getSession(cookie(existing.token))).toEqual(existing.session);
    await expect(restarted.pairWithPassword('wrong password')).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_INVALID' });
    const newDevice = await restarted.pairWithPassword('right password', 'another device');
    expect(restarted.getSession(cookie(newDevice.token))).toEqual(newDevice.session);
    expect(JSON.parse(readFileSync(file, 'utf8')).passwordRate ?? null).toBeNull();
  });

  it('preserves every device session during concurrent valid password logins', async () => {
    const { access, dataDir, now } = fixture();
    await access.setPassword('right password');
    const existing = access.pair(access.createInvite().token, 'existing invitation device');
    const paired = await Promise.all(Array.from({ length: 8 }, (_, index) => access.pairWithPassword('right password', `device ${index}`)));
    const restarted = new PublicAccess({ dataDir, origin, now });
    expect(restarted.listDevices()).toHaveLength(9);
    for (const device of [existing, ...paired]) expect(restarted.getSession(cookie(device.token))).toEqual(device.session);
  });
});

describe('public private-state boundary', () => {
  it('fails closed on malformed or over-permissive state and refuses a changed public origin', () => {
    const { access, dataDir, now } = fixture();
    const { token } = access.pair(access.createInvite().token);
    const file = join(dataDir, 'public-access.json');
    expect(() => new PublicAccess({ dataDir, origin: 'https://different.example', now })).toThrow(PublicAccessError);
    chmodSync(file, 0o644);
    expect(() => access.getSession(cookie(token))).toThrow(PublicAccessError);
    expect(access.classify(request())).toBe('denied');
    chmodSync(file, 0o600);
    writeFileSync(file, '{broken');
    expect(() => new PublicAccess({ dataDir, origin, now })).toThrow(PublicAccessError);
  });
  it('rejects unsafe directory permissions and linked state files', () => {
    const { dataDir, now } = fixture();
    const file = join(dataDir, 'public-access.json');
    chmodSync(dataDir, 0o755);
    expect(() => new PublicAccess({ dataDir, origin, now })).toThrow(PublicAccessError);
    chmodSync(dataDir, 0o700);
    const contents = readFileSync(file, 'utf8');
    rmSync(file);
    const target = join(dataDir, 'other.json'); writeFileSync(target, contents, { mode: 0o600 });
    symlinkSync(target, file);
    expect(() => new PublicAccess({ dataDir, origin, now })).toThrow(PublicAccessError);
    rmSync(file); linkSync(target, file);
    expect(() => new PublicAccess({ dataDir, origin, now })).toThrow(PublicAccessError);
  });
  it('keeps the old mobile state untouched', () => {
    const { access, dataDir } = fixture();
    const oldFile = join(dataDir, 'mobile-access.json');
    writeFileSync(oldFile, 'existing private mobile state', { mode: 0o600 });
    access.pair(access.createInvite().token);
    expect(readFileSync(oldFile, 'utf8')).toBe('existing private mobile state');
  });
});
