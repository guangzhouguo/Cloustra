import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inventory, newerWindowsVersion, verifyManifest} from '../windows-update/files.mjs';
import {externalWindowsPublicKey, prepareWindowsSigningRequest} from '../../../scripts/windows-update-package.mjs';
import {hashInstaller, installerDefinitions, installerIdentity, readWindowsPackage, validateInstallerMetadata, winGetManifest} from '../../../scripts/windows-installer.mjs';

const version = '0.3.31';
const metadata = {format: 1, ...installerIdentity, packageVersion: version, installer: 'Cloustra-' + version + '-Windows-x64-Setup.exe', sha256: 'a'.repeat(64)};

async function fixture(channel = 'development') {
  const root = await mkdtemp(join(tmpdir(), 'cloustra-installer-unit-'));
  const app = join(root, 'application');
  const release = {channel, buildId: channel + '-20261112000000000-abcdef00', revision: 'b'.repeat(40), ...(channel === 'stable' ? {version, tag:'v' + version} : {})};
  const keys = generateKeyPairSync('ed25519');
  const put = async (path, value) => { await mkdir(join(app, path, '..'), {recursive: true}); await writeFile(join(app, path), value); };
  await put('Cloustra.exe', 'fixture executable');
  await put('resources/app.asar', 'fixture desktop');
  await put('resources/host/runtime/node.exe', 'fixture node');
  await put('resources/host/dist/server/release-info.json', JSON.stringify(release));
  await put('resources/host/dist/client/release-info.json', JSON.stringify(release));
  await put('resources/host/installation.json', JSON.stringify({format:1,application:'mac-butler',channel,buildId:release.buildId}));
  await put('resources/cloustra-windows-update-public.pem', keys.publicKey.export({type: 'spki', format: 'pem'}));
  await writeFile(join(root,'public.pem'), keys.publicKey.export({type: 'spki', format: 'pem'}));
  await put('windows-build.json', JSON.stringify({format: 1, platform: 'win32', arch: 'x64', entry: 'Cloustra.exe', release}));
  const payload = JSON.stringify({format: 1, platform: 'win32', arch: 'x64', channel: 'development', version, ...release, files: await inventory(app)});
  await writeFile(join(root, 'Cloustra-Windows-update.json'), JSON.stringify({format: 1, payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString('base64')}));
  return {root, app, release, keys, close: () => rm(root, {recursive: true, force: true, maxRetries: 5})};
}

test('installer accepts the complete signed package and its desktop version', async () => {
  const f = await fixture();
  try { assert.equal((await readWindowsPackage(f.app)).version, version); }
  finally { await f.close(); }
});

test('installer rejects changed or extra files before invoking the compiler', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.app, 'Cloustra.exe'), 'changed');
    await assert.rejects(readWindowsPackage(f.app), /SHA-256/);
    await writeFile(join(f.app, 'Cloustra.exe'), 'fixture executable');
    await writeFile(join(f.app, 'untracked-account.json'), 'synthetic unexpected file');
    await assert.rejects(readWindowsPackage(f.app), /SHA-256/);
  } finally { await f.close(); }
});

test('stable installer checks the release tag and independent signing identity', async t => {
  const f = await fixture('stable');
  t.after(() => f.close());
  const previous = process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR;
  t.after(() => { if (previous === undefined) delete process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR; else process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR = previous; });
  delete process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR;
  await assert.rejects(readWindowsPackage(f.app), /identity/);
  process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR = f.root;
  assert.equal((await readWindowsPackage(f.app)).channel, 'stable');
  const client = join(f.app, 'resources/host/dist/client/release-info.json');
  await writeFile(client, JSON.stringify({...f.release,tag:'v0.0.1'}));
  await assert.rejects(readWindowsPackage(f.app), /identity/);
  const stable = {...metadata, packageIdentifier:'Cloustra.Desktop', packageName:'Cloustra', productCode:'Cloustra.Desktop_is1'};
  assert.equal(validateInstallerMetadata(stable),stable);
  assert.throws(() => validateInstallerMetadata({...stable,packageName:metadata.packageName}), /metadata/);
});

test('installer rejects mixed build identities and invalid package signatures', async () => {
  const f = await fixture();
  try {
    const path = join(f.app, 'windows-build.json');
    const original = await readFile(path, 'utf8');
    const altered = JSON.parse(original);
    altered.release.buildId = 'development-20261112000000001-abcdef00';
    await writeFile(path, JSON.stringify(altered));
    await assert.rejects(readWindowsPackage(f.app), /identity/);
    await writeFile(path, original);
    const manifestPath = join(f.root, 'Cloustra-Windows-update.json');
    const envelope = JSON.parse(await readFile(manifestPath, 'utf8'));
    envelope.payload += ' ';
    await writeFile(manifestPath, JSON.stringify(envelope));
    await assert.rejects(readWindowsPackage(f.app), /签名/);
  } finally { await f.close(); }
});

test('WinGet metadata rejects traversal, identity changes and mismatched version names', () => {
  assert.equal(validateInstallerMetadata(metadata), metadata);
  for (const altered of [
    {...metadata, installer: '../installer.exe'},
    {...metadata, productCode: 'AnotherApp_is1'},
    {...metadata, packageIdentifier: 'Another.App'},
    {...metadata, packageVersion: '0.3.30'},
    {...metadata, sha256: 'invalid'},
  ]) assert.throws(() => validateInstallerMetadata(altered), /metadata/);
});

test('WinGet accepts HTTPS or exact loopback and rejects credential-bearing or remote HTTP URLs', () => {
  for (const url of ['https://packages.example.test/Cloustra.exe', 'http://127.0.0.1:12345/random/installer.exe']) {
    const manifest = winGetManifest(metadata, url);
    assert.match(manifest, /Scope: user/);
    assert.match(manifest, /UpgradeBehavior: deny/);
    assert.match(manifest, /InstallerSha256: a{64}/);
    assert.match(manifest, /ProductCode: "Cloustra\.Development_is1"/);
  }
  for (const url of ['http://example.test/setup.exe', 'http://localhost/setup.exe', 'file:///C:/setup.exe', 'https://user:token@example.test/setup.exe', 'https://example.test/setup.exe#secret', 'https://example.test/setup.exe?token=secret']) {
    assert.throws(() => winGetManifest(metadata, url), /URL/);
  }
});

test('compiler definitions quote paths and reject injected lines and invalid versions', () => {
  const options = {appDirectory: 'app with spaces', outputDirectory: 'output with spaces', version};
  assert.match(installerDefinitions(options), /#define CloustraVersion "0\.3\.31"/);
  assert.throws(() => installerDefinitions({...options, appDirectory: 'bad\n[Run]'}), /definition/);
  assert.throws(() => installerDefinitions({...options, version: '0.3.31\n#define Attack'}), /identity/);
});

test('installer SHA-256 covers actual bytes', async () => {
  const f = await fixture();
  try {
    const before = await hashInstaller(join(f.app, 'Cloustra.exe'));
    await writeFile(join(f.app, 'Cloustra.exe'), 'modified executable');
    assert.notEqual(await hashInstaller(join(f.app, 'Cloustra.exe')), before);
  } finally { await f.close(); }
});


test('public-key-only Windows staging emits a signing request, never an installable unsigned update', async t => {
  const f = await fixture('stable');
  t.after(() => f.close());
  for (const name of ['CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR', 'CLOUSTRA_WINDOWS_STABLE_PUBLIC_KEY']) {
    const before = process.env[name];
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
    delete process.env[name];
  }
  process.env.CLOUSTRA_WINDOWS_STABLE_PUBLIC_KEY = join(f.root, 'public.pem');
  await assert.rejects(prepareWindowsSigningRequest(f.app, f.release, version), /mix external/);
  await rm(join(f.root, 'Cloustra-Windows-update.json'));
  await rm(join(f.app, 'resources/cloustra-windows-update-public.pem'));
  const path = await prepareWindowsSigningRequest(f.app, f.release, version);
  const payload = await readFile(path, 'utf8');
  const publicKey = await externalWindowsPublicKey();
  await assert.rejects(readWindowsPackage(f.app), {code: 'ENOENT'});
  const staged = await readWindowsPackage(f.app, {externalSigning: true});
  assert.deepEqual(staged, JSON.parse(payload));
  assert.throws(() => verifyManifest(staged, publicKey, 'stable'), /签名/);
  const envelope = {format: 1, payload, signature: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64')};
  assert.deepEqual(verifyManifest(envelope, publicKey, 'stable'), staged);
  assert.throws(() => verifyManifest(envelope, publicKey, 'development'), /通道/);
  await writeFile(join(f.app, 'Cloustra.exe'), 'tampered');
  await assert.rejects(readWindowsPackage(f.app, {externalSigning: true}), /SHA-256/);
  await writeFile(join(f.root, 'public.pem'), 'invalid');
  await assert.rejects(externalWindowsPublicKey(), /Ed25519/);
});

test('stable Windows updates require a newer three-part version', () => {
  assert.equal(newerWindowsVersion('1.2.10','1.2.9'), true);
  assert.equal(newerWindowsVersion('1.2.9','1.2.10'), false);
  assert.equal(newerWindowsVersion('1.2.9','1.2.9'), false);
  assert.equal(newerWindowsVersion('1.2.09','1.2.8'), false);
  assert.equal(newerWindowsVersion('1.2.10','development'), false);
});
