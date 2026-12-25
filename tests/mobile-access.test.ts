import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { MobileAccess, MobileAccessError, clearMobileSessionCookie, mobileSessionCookie, type MobileRequest } from '../src/server/mobile-access.js';

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const config = { host: 'my-mac.tail-example.ts.net', ownerLogin: 'owner@example.com' };
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'butler-mobile-')); directories.push(dataDir);
  let clock = Date.parse('2026-10-09T12:00:00.000Z');
  const now = () => clock;
  const access = new MobileAccess({ dataDir, now });
  return { access, dataDir, now, advance: (milliseconds: number) => { clock += milliseconds; } };
}
function remote(overrides: Partial<MobileRequest> = {}): MobileRequest {
  return { host: config.host, origin: `https://${config.host}`, remoteAddress: '127.0.0.1', headers: { 'tailscale-user-login': config.ownerLogin }, method: 'GET', ...overrides };
}
const cookie = (token: string) => `__Host-butler-session=${token}`;
const fixedCode = (digits = 6) => String(randomInt(10 ** digits)).padStart(digits, '0');

describe('mobile request boundary', () => {
  it('keeps direct localhost requests local, without trusting proxy-marked localhost requests', () => {
    const { access } = fixture();
    const local = { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317', remoteAddress: '127.0.0.1', headers: {}, method: 'POST' };
    expect(access.classify(local)).toBe('local');
    expect(access.classify({ ...local, host: 'localhost:4317', origin: undefined })).toBe('local');
    expect(access.classify({ ...local, remoteAddress: '192.168.1.2' })).toBe('denied');
    expect(access.classify({ ...local, origin: 'https://attacker.example' })).toBe('denied');
    for (const header of ['tailscale-user-login', 'Tailscale-User-Name', 'x-forwarded-for', 'X-Forwarded-Host', 'Forwarded']) {
      expect(access.classify({ ...local, headers: { [header]: 'injected' } })).toBe('denied');
    }
  });
  it('requires configured host, owner and loopback proxy independently', () => {
    const { access } = fixture();
    expect(access.classify(remote())).toBe('denied');
    access.configure(config);
    expect(access.classify(remote())).toBe('remote');
    expect(access.classify(remote({ remoteAddress: '::ffff:127.0.0.1' }))).toBe('remote');
    for (const changes of [
      { host: `${config.host}.attacker.example` }, { host: `${config.host}:444` }, { remoteAddress: '100.64.0.1' },
      { headers: {} }, { headers: { 'tailscale-user-login': 'other@example.com' } },
      { headers: { 'tailscale-user-login': [config.ownerLogin] } },
      { headers: { 'tailscale-user-login': config.ownerLogin, 'Tailscale-User-Login': config.ownerLogin } },
      { headers: { 'tailscale-user-login': `${config.ownerLogin},other@example.com` } },
    ]) expect(access.classify(remote(changes))).toBe('denied');
  });
  it('allows navigation without Origin but requires exact HTTPS Origin for writes and websocket', () => {
    const { access } = fixture(); access.configure(config);
    expect(access.classify(remote({ origin: undefined }))).toBe('remote');
    for (const origin of [undefined, 'null', `http://${config.host}`, `https://${config.host}.attacker.example`, `https://${config.host}:444`]) {
      expect(access.classify(remote({ method: 'POST', origin }))).toBe('denied');
      expect(access.classify(remote({ websocket: true, origin }))).toBe('denied');
    }
    expect(access.classify(remote({ method: 'POST' }))).toBe('remote');
    expect(access.classify(remote({ websocket: true }))).toBe('remote');
    expect(access.classify(remote({ origin: 'https://attacker.example' }))).toBe('denied');
  });
  it('uses the dedicated HTTPS port without accepting the existing default-port service', () => {
    const { access } = fixture();
    access.configure({ ...config, host: `${config.host}:8443` });
    expect(access.remoteConfig()?.host).toBe(`${config.host}:8443`);
    expect(access.classify(remote({ host: `${config.host}:8443`, origin: `https://${config.host}:8443`, method: 'POST' }))).toBe('remote');
    expect(access.classify(remote({ host: `${config.host}:8443`, method: 'POST' }))).toBe('denied');
    expect(access.classify(remote({ origin: `https://${config.host}:8443`, method: 'POST' }))).toBe('denied');
    access.configure({ ...config, host: `${config.host}:443` });
    expect(access.remoteConfig()?.host).toBe(config.host);
    expect(access.classify(remote({ method: 'POST' }))).toBe('remote');
  });
});

describe('persistent mobile pairing', () => {
  it('keeps a salted fixed code reusable indefinitely across restarts without storing its plaintext', () => {
    const { access, dataDir, now, advance } = fixture(); access.configure(config);
    const code = fixedCode();
    expect(access.pairingStatus()).toEqual({ fixedCodeEnabled: false });
    expect(access.setFixedCode(code)).toEqual({ fixedCodeEnabled: true });
    const first = access.pair(code, 'first');
    const restarted = new MobileAccess({ dataDir, now });
    expect(restarted.pairingStatus()).toEqual({ fixedCodeEnabled: true });
    const second = restarted.pair(code, 'second');
    expect(first.token).not.toBe(second.token);
    expect(restarted.getSession(cookie(first.token))).toEqual(first.session);
    advance(366 * 24 * 60 * 60 * 1000);
    expect(new MobileAccess({ dataDir, now }).pair(code, 'later').session.deviceName).toBe('later');
    const stored = JSON.parse(readFileSync(join(dataDir, 'mobile-access.json'), 'utf8')).fixedPairing;
    expect(Object.keys(stored).sort()).toEqual(['attempts', 'hash', 'lockedUntil', 'salt']);
    expect(stored.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.salt).toMatch(/^[a-f0-9]{32}$/);
    expect(Object.values(stored)).not.toContain(code);
  });

  it('supports eight digits and updating or removing a fixed code without touching sessions or the one-time code', () => {
    const { access } = fixture(); access.configure(config);
    const existing = access.pair(access.createCode().code);
    const oneTime = access.createCode().code;
    const code = fixedCode(8);
    access.setFixedCode(code);
    expect(access.pair(code).token).toBeTruthy();
    expect(access.getSession(cookie(existing.token))).toEqual(existing.session);
    expect(access.setFixedCode(null)).toEqual({ fixedCodeEnabled: false });
    expect(access.getSession(cookie(existing.token))).toEqual(existing.session);
    expect(access.pair(oneTime).token).toBeTruthy();
    expect(() => access.pair(code)).toThrow(expect.objectContaining({ code: 'PAIR_CODE_REQUIRED' }));
  });

  it('allows one-time and fixed codes together, consuming only the matching one-time code', () => {
    const { access } = fixture(); access.configure(config);
    const code = fixedCode(); access.setFixedCode(code);
    const oneTime = access.createCode().code;
    access.pair(code);
    expect(access.pair(oneTime).token).toBeTruthy();
    expect(() => access.pair(oneTime)).toThrow(expect.objectContaining({ code: 'PAIR_CODE_INVALID' }));
    expect(access.pair(code).token).toBeTruthy();
    expect(access.pair(code).token).toBeTruthy();
  });

  it('replaces only the fixed credential while preserving current device sessions', () => {
    const { access } = fixture(); access.configure(config);
    const old = fixedCode(); access.setFixedCode(old);
    const device = access.pair(old);
    const next = `${(Number(old[0]) + 1) % 10}${old.slice(1)}`;
    access.setFixedCode(next);
    expect(() => access.pair(old)).toThrow(expect.objectContaining({ code: 'PAIR_CODE_INVALID' }));
    expect(access.pair(next).token).toBeTruthy();
    expect(access.getSession(cookie(device.token))).toEqual(device.session);
  });

  it('still consumes a one-time code when the Mac explicitly selects the same value as the fixed code', () => {
    const { access, dataDir } = fixture(); access.configure(config);
    const code = access.createCode().code;
    access.setFixedCode(code);
    access.pair(code);
    expect(JSON.parse(readFileSync(join(dataDir, 'mobile-access.json'), 'utf8')).pairing).toBeNull();
    expect(access.pair(code).token).toBeTruthy();
  });

  it('persists a shared fixed-code lock across formats, expired one-time codes, new one-time codes and restarts', () => {
    const { access, dataDir, now, advance } = fixture(); access.configure(config);
    const code = fixedCode(); access.setFixedCode(code);
    const expired = access.createCode().code;
    advance(5 * 60 * 1000);
    const wrongSix = `${(Number(code[0]) + 1) % 10}${code.slice(1)}`;
    for (const input of [expired, wrongSix, 'invalid', '', '1234567']) {
      expect(() => new MobileAccess({ dataDir, now }).pair(input)).toThrow(MobileAccessError);
    }
    const restarted = new MobileAccess({ dataDir, now });
    expect(() => restarted.pair(code)).toThrow(expect.objectContaining({ status: 429, code: 'PAIR_CODE_LOCKED' }));
    const oneTime = restarted.createCode().code;
    expect(() => restarted.pair(oneTime)).toThrow(expect.objectContaining({ status: 429 }));
    expect(restarted.pairingStatus()).toEqual({ fixedCodeEnabled: true });
    advance(15 * 60 * 1000 - 1);
    expect(() => new MobileAccess({ dataDir, now }).pair(code)).toThrow(expect.objectContaining({ status: 429 }));
    advance(1);
    const unlocked = new MobileAccess({ dataDir, now });
    expect(unlocked.pair(code).token).toBeTruthy();
    expect(unlocked.pair(code).token).toBeTruthy();
  });

  it('does not erase fixed-code failures when a one-time code succeeds', () => {
    const { access } = fixture(); access.configure(config);
    const code = fixedCode(); access.setFixedCode(code);
    for (let i = 0; i < 4; i++) expect(() => access.pair('invalid')).toThrow();
    expect(access.pair(access.createCode().code).token).toBeTruthy();
    expect(() => access.pair('invalid')).toThrow(expect.objectContaining({ status: 429 }));
    expect(() => access.pair(code)).toThrow(expect.objectContaining({ status: 429 }));
  });

  it('resets fixed-code failures after successful fixed-code pairing and after lock expiry', () => {
    const { access, advance } = fixture(); access.configure(config);
    const code = fixedCode(); access.setFixedCode(code);
    for (let i = 0; i < 4; i++) expect(() => access.pair('invalid')).toThrow(expect.objectContaining({ status: 400 }));
    access.pair(code);
    for (let i = 0; i < 4; i++) expect(() => access.pair('invalid')).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => access.pair('invalid')).toThrow(expect.objectContaining({ status: 429 }));
    advance(15 * 60 * 1000);
    expect(() => access.pair('invalid')).toThrow(expect.objectContaining({ status: 400 }));
    expect(access.pair(code).token).toBeTruthy();
  });

  it('preserves a fixed code for the same identity and clears it for identity changes or disabling access', () => {
    const { access } = fixture(); access.configure(config);
    const code = fixedCode(); access.setFixedCode(code);
    access.configure({ ...config });
    expect(access.pair(code).token).toBeTruthy();
    access.configure({ ...config, ownerLogin: 'changed@example.com' });
    expect(access.pairingStatus()).toEqual({ fixedCodeEnabled: false });
    expect(() => access.pair(code)).toThrow();
    access.setFixedCode(code);
    access.configure(null);
    expect(access.pairingStatus()).toEqual({ fixedCodeEnabled: false });
    expect(() => access.setFixedCode(code)).toThrow(expect.objectContaining({ code: 'MOBILE_DISABLED' }));
  });

  it('accepts legacy state without fixed-code fields and rejects malformed fixed-code setup without changing state', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    const filename = join(dataDir, 'mobile-access.json');
    const legacy = JSON.parse(readFileSync(filename, 'utf8'));
    delete legacy.fixedPairing;
    writeFileSync(filename, JSON.stringify(legacy), { mode: 0o600 });
    const restarted = new MobileAccess({ dataDir, now });
    expect(restarted.pairingStatus()).toEqual({ fixedCodeEnabled: false });
    const code = fixedCode(); restarted.setFixedCode(code);
    const before = readFileSync(filename, 'utf8');
    for (const invalid of ['12345', '1234567', '123456789', 'abcdef', ' 123456', '123456\n', 123456, undefined]) {
      expect(() => restarted.setFixedCode(invalid as string)).toThrow(MobileAccessError);
    }
    expect(readFileSync(filename, 'utf8')).toBe(before);
    expect(restarted.pair(code).token).toBeTruthy();
  });

  it('rejects inconsistent persisted fixed-code lock counters rather than resetting their protection', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    access.setFixedCode(fixedCode());
    const filename = join(dataDir, 'mobile-access.json');
    const state = JSON.parse(readFileSync(filename, 'utf8'));
    state.fixedPairing.attempts = 5;
    writeFileSync(filename, JSON.stringify(state), { mode: 0o600 });
    expect(() => new MobileAccess({ dataDir, now })).toThrow(expect.objectContaining({ code: 'MOBILE_STATE_UNAVAILABLE' }));
  });

  it('consumes a code once and persists a private hashed session across restart', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    const { code, expiresAt } = access.createCode();
    expect(code).toMatch(/^\d{8}$/);
    expect(expiresAt).toBe('2026-10-09T12:05:00.000Z');
    const { token, session } = access.pair(code, '我的 iPhone');
    expect(session.deviceName).toBe('我的 iPhone');
    expect(session.expiresAt).toBe('2026-11-08T12:00:00.000Z');
    expect(access.getSession(cookie(token))).toEqual(session);
    expect(() => access.pair(code, 'second')).toThrow(MobileAccessError);
    const restarted = new MobileAccess({ dataDir, now });
    expect(restarted.remoteConfig()).toEqual(config);
    expect(restarted.getSession(cookie(token))).toEqual(session);
    expect(restarted.listDevices()).toEqual([session]);
    const raw = readFileSync(join(dataDir, 'mobile-access.json'), 'utf8');
    expect(raw).not.toContain(token);
    expect(raw).not.toContain(code);
    expect(statSync(join(dataDir, 'mobile-access.json')).mode & 0o777).toBe(0o600);
  });
  it('invalidates the old code when Mac generates a new one', () => {
    const { access } = fixture(); access.configure(config);
    const old = access.createCode().code;
    const next = access.createCode().code;
    expect(next).not.toBe(old);
    expect(() => access.pair(old)).toThrow(MobileAccessError);
    expect(access.pair(next).session.deviceName).toBe('移动设备');
  });
  it('persists all five failed attempts, including malformed codes, over restarts', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    const { code } = access.createCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const restarted = new MobileAccess({ dataDir, now });
      expect(() => restarted.pair('invalid')).toThrow(MobileAccessError);
    }
    const restarted = new MobileAccess({ dataDir, now });
    expect(() => restarted.pair(code)).toThrow(expect.objectContaining({ status: 429 }));
    expect(restarted.listDevices()).toEqual([]);
    const fresh = restarted.createCode().code;
    expect(restarted.pair(fresh).token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('expires a code after exactly five minutes and sessions after thirty days', () => {
    const { access, advance } = fixture(); access.configure(config);
    const expired = access.createCode().code;
    advance(5 * 60 * 1000);
    expect(() => access.pair(expired)).toThrow(MobileAccessError);
    const { token, session } = access.pair(access.createCode().code);
    advance(30 * 24 * 60 * 60 * 1000 - 1);
    expect(access.getSession(cookie(token))?.id).toBe(session.id);
    advance(1);
    expect(access.getSession(cookie(token))).toBeNull();
    expect(access.isSessionValid(session.id)).toBe(false);
    expect(access.listDevices()).toEqual([]);
  });
  it('revokes only the selected session and persists revocation', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    const first = access.pair(access.createCode().code, 'first');
    const second = access.pair(access.createCode().code, 'second');
    access.revoke(first.session.id);
    const restarted = new MobileAccess({ dataDir, now });
    expect(restarted.getSession(cookie(first.token))).toBeNull();
    expect(restarted.isSessionValid(first.session.id)).toBe(false);
    expect(restarted.getSession(cookie(second.token))).toEqual(second.session);
  });
  it('preserves sessions for identical configuration but clears codes and sessions when configuration changes', () => {
    const { access } = fixture(); access.configure(config);
    const first = access.pair(access.createCode().code);
    access.configure({ ...config });
    expect(access.getSession(cookie(first.token))).not.toBeNull();
    const oldCode = access.createCode().code;
    access.configure({ ...config, ownerLogin: 'changed@example.com' });
    expect(access.getSession(cookie(first.token))).toBeNull();
    expect(() => access.pair(oldCode)).toThrow(MobileAccessError);
    const next = access.pair(access.createCode().code);
    access.configure(null);
    expect(access.getSession(cookie(next.token))).toBeNull();
    expect(access.remoteConfig()).toBeNull();
    expect(() => access.createCode()).toThrow(MobileAccessError);
  });
  it('rejects ambiguous, malformed and unrelated cookies and does not expose hashes', () => {
    const { access } = fixture(); access.configure(config);
    const { token, session } = access.pair(access.createCode().code);
    for (const input of [undefined, '', 'other=abc', cookie('a'.repeat(43)), cookie(`${token}x`), `${cookie(token)}; ${cookie(token)}`, `${cookie(token)}; __Host-butler-session=invalid`]) {
      expect(access.getSession(input)).toBeNull();
    }
    expect(access.getSession(`other=irrelevant; ${cookie(token)}`)).toEqual(session);
    expect(Object.keys(session).sort()).toEqual(['deviceName', 'expiresAt', 'id']);
    expect(Object.keys(access.listDevices()[0]).sort()).toEqual(['deviceName', 'expiresAt', 'id']);
  });
  it('rejects unsafe configuration without changing the existing pairing', () => {
    const { access } = fixture(); access.configure(config);
    const { token } = access.pair(access.createCode().code);
    for (const host of ['127.0.0.1', 'https://my-mac.ts.net', 'mac.ts.net/evil', 'mac.ts.net:0', 'mac.ts.net:65536', 'mac.ts.net.attacker.example', 'mac.ts.net\r\nX-Test: bad']) {
      expect(() => access.configure({ ...config, host })).toThrow(MobileAccessError);
    }
    expect(() => access.configure({ ...config, ownerLogin: 'owner@example.com,attacker@example.com' })).toThrow(MobileAccessError);
    expect(access.getSession(cookie(token))).not.toBeNull();
  });
  it('rejects symlink or broadly readable state instead of trusting it', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    const filename = join(dataDir, 'mobile-access.json');
    chmodSync(filename, 0o644);
    expect(() => new MobileAccess({ dataDir, now }).remoteConfig()).toThrow();
    rmSync(filename);
    const other = join(dataDir, 'other.json'); writeFileSync(other, '{}', { mode: 0o600 }); symlinkSync(other, filename);
    expect(() => new MobileAccess({ dataDir, now }).remoteConfig()).toThrow();
    expect(readFileSync(other, 'utf8')).toBe('{}');
  });
  it('rejects corrupted state rather than resetting failed-attempt counters', () => {
    const { access, dataDir, now } = fixture(); access.configure(config);
    access.createCode();
    writeFileSync(join(dataDir, 'mobile-access.json'), '{broken', { mode: 0o600 });
    expect(() => new MobileAccess({ dataDir, now }).createCode()).toThrow();
  });
  it('sets browser-enforced cookie attributes and clears the same cookie scope', () => {
    const { access } = fixture(); access.configure(config);
    const { token } = access.pair(access.createCode().code);
    const header = mobileSessionCookie(token);
    expect(header).toContain(`${cookie(token)};`);
    for (const attribute of ['Path=/', 'Max-Age=2592000', 'HttpOnly', 'Secure', 'SameSite=Strict']) expect(header).toContain(attribute);
    expect(header).not.toContain('Domain=');
    expect(clearMobileSessionCookie()).toContain('__Host-butler-session=;');
    expect(clearMobileSessionCookie()).toContain('Max-Age=0');
    expect(() => mobileSessionCookie('injected\r\nHeader: value')).toThrow();
  });
});
