import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PublicAccess } from '../src/server/public-access';

const directories: string[] = [];
const password = 'correct horse battery';
afterEach(() => directories.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'butler-password-')); directories.push(dataDir);
  let clock = Date.now();
  const options = { dataDir, origin: 'https://butler.example', now: () => clock };
  return { access: new PublicAccess(options), restart: () => new PublicAccess(options), dataDir, advance: (ms: number) => { clock += ms; } };
}
const cookie = (token: string) => `__Host-butler-public=${token}`;

it('starts disabled and rejects empty passwords without enabling access', async () => {
  const { access } = fixture();
  expect(access.passwordStatus()).toEqual({ passwordEnabled: false });
  await expect(access.pairWithPassword(password)).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_DISABLED' });
  for (const invalid of ['', '   ', '\n', 'abc\u0000']) await expect(access.setPassword(invalid)).rejects.toMatchObject({ status: 400 });
  expect(access.passwordStatus().passwordEnabled).toBe(false);
});

it.each(['7','01234','我的连接密码','a'.repeat(256)])('pairs using a user-chosen password length (%#)', async value => {
  const {access,restart}=fixture();
  await expect(access.setPassword(value)).resolves.toEqual({passwordEnabled:true});
  const paired=await restart().pairWithPassword(value,'另一台设备');
  expect(access.getSession(cookie(paired.token))?.deviceName).toBe('另一台设备');
});

it('pairs multiple independent devices with a persistent hashed password while retaining one-time invites', async () => {
  const { access, restart, dataDir } = fixture();
  const invite = access.createInvite();
  await access.setPassword(password);
  const first = await access.pairWithPassword(password, 'iPad');
  const second = await restart().pairWithPassword(password, 'Laptop');
  const third = access.pair(invite.token, 'Phone');
  expect(new Set([first.token, second.token, third.token]).size).toBe(3);
  const saved = readFileSync(join(dataDir, 'public-access.json'), 'utf8');
  for (const secret of [password, first.token, second.token]) expect(saved).not.toContain(secret);
  expect(restart().getSession(cookie(first.token))?.deviceName).toBe('iPad');
  access.revoke(first.session.id);
  expect(access.getSession(cookie(first.token))).toBeNull();
  expect(access.getSession(cookie(second.token))).not.toBeNull();
});

it('rotates and disables new password access without removing existing device sessions', async () => {
  const { access } = fixture();
  await access.setPassword(password);
  const first = await access.pairWithPassword(password);
  await access.setPassword('another long password');
  await expect(access.pairWithPassword(password)).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_INVALID' });
  await expect(access.pairWithPassword('another long password')).resolves.toHaveProperty('token');
  await access.setPassword(null);
  await expect(access.pairWithPassword('another long password')).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_DISABLED' });
  expect(access.getSession(cookie(first.token))).not.toBeNull();
  expect(access.pair(access.createInvite().token)).toHaveProperty('token');
});

it('allows password retries across restarts and retains independent invitation access', async () => {
  const { access, restart } = fixture();
  await access.setPassword(password);
  for (let i = 0; i < 8; i++) await expect(restart().pairWithPassword('wrong long password')).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_INVALID' });
  await expect(restart().pairWithPassword(password)).resolves.toHaveProperty('token');
  expect(access.pair(access.createInvite().token)).toHaveProperty('token');
});

it('does not resurrect a password disabled during asynchronous verification', async () => {
  const { access } = fixture(); await access.setPassword(password);
  const attempt = access.pairWithPassword(password);
  await access.setPassword(null);
  await expect(attempt).rejects.toMatchObject({ code: 'PUBLIC_PASSWORD_CHANGED' });
  expect(access.listDevices()).toHaveLength(0);
});
