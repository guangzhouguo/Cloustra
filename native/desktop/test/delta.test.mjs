import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, chmod, stat, lstat, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {generateKeyPairSync, randomBytes, createHash, sign} from 'node:crypto';
import {gzipSync, gunzipSync} from 'node:zlib';
import {createDelta, inspectDelta, stageDelta, DELTA_LIMITS} from '../updates/delta.mjs';
import * as delta from '../updates/delta.mjs';

const keys = generateKeyPairSync('ed25519');
const compatibility = {electron: '45.0.0', nodeMajor: 24, dependencies: {ws: '8.22.0'}};
const metadata = {version: '0.2.0', buildId: 'build-new', channel: 'development', compatibility, nativeHelperChanged: false};
const canonical = value => value && typeof value === 'object'
  ? Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  : JSON.stringify(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const encode = envelope => gzipSync(Buffer.from(canonical(envelope)));
function resign(envelope) {
  envelope.signature = sign(null, Buffer.from(canonical({manifest: envelope.manifest, blobsSha256: sha256(canonical(envelope.blobs))})), keys.privateKey).toString('base64');
  return encode(envelope);
}
async function exists(file) {
  try {await lstat(file); return true;} catch (error) {if (error.code === 'ENOENT') return false; throw error;}
}
async function put(root, name, data, mode = 0o644) {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, data, {mode});
  await chmod(file, mode);
}
async function fixture(t, names = ['shell', 'client', 'server']) {
  const parent = await mkdtemp(path.join(tmpdir(), 'cloustra-delta-'));
  t.after(() => rm(parent, {recursive: true, force: true}));
  // Ancestor-destination cases must reach overlap validation, not the system
  // temp directory's sticky-bit check. Keep that parent inside our fixture.
  const directory = path.join(parent, 'fixture');
  await mkdir(directory, {mode: 0o700});
  const baseRoots = {}, targetRoots = {}, destinationRoots = {};
  for (const name of names) {
    baseRoots[name] = path.join(directory, `base-${name}`);
    targetRoots[name] = path.join(directory, `target-${name}`);
    destinationRoots[name] = path.join(directory, `staged-${name}`);
    await mkdir(baseRoots[name]);
    await mkdir(targetRoots[name]);
  }
  return {directory, baseRoots, targetRoots, destinationRoots};
}
const build = f => createDelta({...f, privateKey: keys.privateKey, metadata});
test('activation rechecks both live base and staged target after preparation',async t=>{
 assert.equal(typeof delta.verifyDeltaPair,'function');
 const f=await fixture(t);for(const name of Object.keys(f.baseRoots)){await put(f.baseRoots[name],'file','old');await put(f.targetRoots[name],'file','new');}
 const buffer=await build(f),input={buffer,publicKey:keys.publicKey,baseRoots:f.baseRoots,targetRoots:f.targetRoots};
 await delta.verifyDeltaPair(input);
 await put(f.baseRoots.shell,'file','modified after staging');await assert.rejects(delta.verifyDeltaPair(input),/base inventory/);
 await put(f.baseRoots.shell,'file','old');await put(f.targetRoots.server,'file','tampered target');await assert.rejects(delta.verifyDeltaPair(input),/target inventory/);
});
const stage = (f, buffer, extra = {}) => stageDelta({...f, buffer, publicKey: keys.publicKey, expectedCompatibility: compatibility, ...extra});
async function noOutput(f) {
  for (const root of Object.values(f.destinationRoots)) assert.equal(await exists(root), false, `unexpected output: ${root}`);
}

test('small changes to shell, workbench and backend omit a large unchanged payload', async t => {
  const f = await fixture(t);
  const unchanged = randomBytes(4 * 1024 * 1024);
  await put(f.baseRoots.shell, 'runtime.dat', unchanged);
  await put(f.targetRoots.shell, 'runtime.dat', unchanged);
  for (const name of Object.keys(f.baseRoots)) {
    await put(f.baseRoots[name], 'entry.js', `old ${name}`);
    await put(f.targetRoots[name], 'entry.js', `new ${name}`);
  }
  const buffer = await build(f);
  assert.ok(buffer.length < 10_000, `package unexpectedly large: ${buffer.length}`);
  t.diagnostic(`${buffer.length} package bytes for 29 changed bytes with a 4 MiB unchanged payload`);
  const {manifest, changes} = inspectDelta(buffer, keys.publicKey);
  assert.equal(manifest.format, 'cloustra-file-delta-v1');
  assert.deepEqual(manifest.metadata, metadata);
  assert.equal(manifest.base.length, 4);
  assert.equal(manifest.target.length, 4);
  assert.equal(changes.length, 3);
  assert.ok(changes.every(change => change.operation === 'write' && Buffer.isBuffer(change.data)));
  const result = await stage(f, buffer);
  assert.equal(result.packageBytes, buffer.length);
  assert.equal(result.changedBytes, 29);
  for (const name of Object.keys(f.baseRoots)) {
    assert.equal(await readFile(path.join(f.destinationRoots[name], 'entry.js'), 'utf8'), `new ${name}`);
    assert.equal(await readFile(path.join(f.baseRoots[name], 'entry.js'), 'utf8'), `old ${name}`);
  }
  assert.deepEqual(await readFile(path.join(f.destinationRoots.shell, 'runtime.dat')), unchanged);
});

test('staging handles additions, deletions, executable mode changes and file-directory replacements', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.baseRoots.shell, 'gone.txt', 'remove');
  await put(f.baseRoots.shell, 'bin/run', 'same bytes', 0o644);
  await put(f.targetRoots.shell, 'bin/run', 'same bytes', 0o755);
  await put(f.targetRoots.shell, 'new/file.txt', 'added');
  await put(f.baseRoots.shell, 'becomes-directory', 'old file');
  await put(f.targetRoots.shell, 'becomes-directory/child', 'new child');
  await put(f.baseRoots.shell, 'becomes-file/child', 'old child');
  await put(f.targetRoots.shell, 'becomes-file', 'new file');
  const buffer = await build(f);
  const {changes} = inspectDelta(buffer, keys.publicKey);
  assert.equal(changes.find(change => change.path === 'bin/run').operation, 'mode');
  assert.equal(changes.find(change => change.path === 'gone.txt').operation, 'delete');
  await stage(f, buffer);
  assert.equal(await exists(path.join(f.destinationRoots.shell, 'gone.txt')), false);
  assert.equal((await stat(path.join(f.destinationRoots.shell, 'bin/run'))).mode & 0o777, 0o755);
  assert.equal((await stat(path.join(f.baseRoots.shell, 'bin/run'))).mode & 0o777, 0o644);
  assert.equal(await readFile(path.join(f.destinationRoots.shell, 'becomes-directory/child'), 'utf8'), 'new child');
  assert.equal(await readFile(path.join(f.destinationRoots.shell, 'becomes-file'), 'utf8'), 'new file');
});

test('multi-megabyte changed binary assets round trip within package limits', async t => {
  const f = await fixture(t, ['client']);
  const payload = randomBytes(2 * 1024 * 1024);
  await put(f.targetRoots.client, 'assets.bin', payload);
  const buffer = await build(f);
  await stage(f, buffer);
  assert.deepEqual(await readFile(path.join(f.destinationRoots.client, 'assets.bin')), payload);
});

test('wrong keys and altered manifests or bytes fail verification before writing', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.targetRoots.shell, 'new.txt', 'new payload');
  const buffer = await build(f);
  const wrongKeys = generateKeyPairSync('ed25519');
  assert.throws(() => inspectDelta(buffer, wrongKeys.publicKey), /signature/i);
  for (const alter of [
    envelope => {envelope.manifest.metadata.version = 'forged';},
    envelope => {envelope.blobs[0].data = Buffer.from('bad payload').toString('base64');},
    envelope => {envelope.signature = Buffer.alloc(64).toString('base64');},
  ]) {
    const envelope = JSON.parse(gunzipSync(buffer));
    alter(envelope);
    await assert.rejects(stage(f, encode(envelope)), /signature|payload|digest/i);
    await noOutput(f);
  }
  const envelope = JSON.parse(gunzipSync(buffer));
  envelope.blobs[0].data = Buffer.from('bad payload').toString('base64');
  await assert.rejects(stage(f, resign(envelope)), /payload|digest/i);
  await noOutput(f);
});

test('changed, extra, missing and mode-altered installed files reject the base before writes', async t => {
  for (const mutation of ['content', 'extra', 'missing', 'mode']) {
    await t.test(mutation, async t => {
      const f = await fixture(t, ['client']);
      await put(f.baseRoots.client, 'index.html', 'original');
      await put(f.targetRoots.client, 'index.html', 'updated');
      const buffer = await build(f);
      if (mutation === 'content') await put(f.baseRoots.client, 'index.html', 'changed');
      if (mutation === 'extra') await put(f.baseRoots.client, 'extra.txt', 'surprise');
      if (mutation === 'missing') await rm(path.join(f.baseRoots.client, 'index.html'));
      if (mutation === 'mode') await chmod(path.join(f.baseRoots.client, 'index.html'), 0o755);
      await assert.rejects(stage(f, buffer), /base inventory/i);
      await noOutput(f);
    });
  }
});

test('runtime or dependency compatibility must match exactly before staging', async t => {
  const f = await fixture(t, ['server']);
  const buffer = await build(f);
  for (const expectedCompatibility of [undefined, {...compatibility, electron: '46.0.0'}, {...compatibility, nodeMajor: 25}, {...compatibility, dependencies: {ws: '8.22.1'}}, {...compatibility, extra: true}]) {
    await assert.rejects(stage(f, buffer, {expectedCompatibility}), /compatibility/i);
    await noOutput(f);
  }
});

test('validly signed malicious paths, duplicate entries, conflicting paths and unsafe modes are rejected', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.targetRoots.shell, 'safe.txt', 'hello');
  const buffer = await build(f);
  for (const badPath of ['../escape', '/escape', 'a/../../escape', 'a\\escape', 'C:/escape', 'a//b', 'a/./b', '__proto__/escape', 'a/constructor', 'a/prototype', 'a\0b']) {
    const envelope = JSON.parse(gunzipSync(buffer));
    envelope.manifest.target[0].path = badPath;
    envelope.manifest.changes[0].path = badPath;
    assert.throws(() => inspectDelta(resign(envelope), keys.publicKey), /path/i, badPath);
  }
  for (const mutation of [
    envelope => envelope.manifest.target.push({...envelope.manifest.target[0]}),
    envelope => envelope.manifest.target.push({...envelope.manifest.target[0], path: 'SAFE.txt'}),
    envelope => envelope.manifest.target.push({...envelope.manifest.target[0], path: 'safe.txt/child'}),
    envelope => {envelope.manifest.target[0].root = 'unknown';},
    envelope => {envelope.manifest.target[0].mode = 0o4755;},
    envelope => {envelope.manifest.target[0].size = Number.MAX_SAFE_INTEGER;},
    envelope => {envelope.manifest.changes = [];},
    envelope => {envelope.manifest.metadata = JSON.parse('{"__proto__":{"polluted":true}}');},
  ]) {
    const envelope = JSON.parse(gunzipSync(buffer));
    mutation(envelope);
    assert.throws(() => inspectDelta(resign(envelope), keys.publicKey), /duplicate|collision|conflict|inventory|root|mode|limit|change|key|metadata/i);
  }
  await noOutput(f);
  assert.equal({}.polluted, undefined);
});

test('noncanonical or malformed containers cannot hide duplicate JSON keys or unauthenticated blobs', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.targetRoots.shell, 'safe.txt', 'hello');
  const buffer = await build(f);
  const plain = gunzipSync(buffer).toString('utf8');
  assert.throws(() => inspectDelta(gzipSync(Buffer.from(plain.replace('"manifest":', '"signature":"ignored","manifest":'))), keys.publicKey), /canonical|duplicate/i);
  assert.throws(() => inspectDelta(Buffer.from('not gzip'), keys.publicKey), /gzip|format|package/i);
  assert.throws(() => inspectDelta(buffer.subarray(0, -3), keys.publicKey), /gzip|package/i);
  const envelope = JSON.parse(plain);
  envelope.blobs.push({sha256: sha256('unused'), data: Buffer.from('unused').toString('base64')});
  assert.throws(() => inspectDelta(resign(envelope), keys.publicKey), /blob|payload/i);
});

test('case aliases for directories are rejected before creating a staging root', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.targetRoots.shell, 'A/first', 'one');
  await put(f.targetRoots.shell, 'B/second', 'two');
  const envelope = JSON.parse(gunzipSync(await build(f)));
  envelope.manifest.target[1].path = 'a/second';
  envelope.manifest.changes[1].path = 'a/second';
  assert.throws(() => inspectDelta(resign(envelope), keys.publicKey), /collision|alias/i);
  await noOutput(f);
});

test('compressed, inflated, inventory-count and inventory-byte limits reject oversized input', async t => {
  const f = await fixture(t, ['shell']);
  assert.throws(() => inspectDelta(Buffer.alloc(DELTA_LIMITS.compressedBytes + 1), keys.publicKey), /size limit/i);
  const expanded = gzipSync(Buffer.alloc(DELTA_LIMITS.expandedBytes + 1, ' '));
  assert.throws(() => inspectDelta(expanded, keys.publicKey), /expanded size limit/i);
  const buffer = await build(f);
  const empty = {root: 'shell', path: 'file', size: 0, mode: 0o644, sha256: sha256('')};
  const tooMany = JSON.parse(gunzipSync(buffer));
  tooMany.manifest.target = Array.from({length: DELTA_LIMITS.files + 1}, (_, index) => ({...empty, path: String(index).padStart(6, '0')}));
  assert.throws(() => inspectDelta(resign(tooMany), keys.publicKey), /file count limit/i);
  const tooLarge = JSON.parse(gunzipSync(buffer));
  tooLarge.manifest.target = Array.from({length: DELTA_LIMITS.inventoryBytes / DELTA_LIMITS.fileBytes + 1}, (_, index) => ({...empty, path: String(index), size: DELTA_LIMITS.fileBytes}));
  assert.throws(() => inspectDelta(resign(tooLarge), keys.publicKey), /byte limit/i);
  await noOutput(f);
});

test('symlinks and special permission bits are forbidden during creation and base verification', async t => {
  const f = await fixture(t, ['shell']);
  const outside = path.join(f.directory, 'outside.txt');
  await writeFile(outside, 'private content');
  await symlink(outside, path.join(f.targetRoots.shell, 'link'));
  await assert.rejects(build(f), /symlink/i);
  await rm(path.join(f.targetRoots.shell, 'link'));
  await put(f.targetRoots.shell, 'unsafe', 'executable', 0o4755);
  await assert.rejects(build(f), /mode|permission/i);
  await rm(path.join(f.targetRoots.shell, 'unsafe'));
  const buffer = await build(f);
  await symlink(outside, path.join(f.baseRoots.shell, 'link'));
  await assert.rejects(stage(f, buffer), /symlink/i);
  await noOutput(f);
  assert.equal(await readFile(outside, 'utf8'), 'private content');
});

test('overlapping, aliased, missing and existing destinations are refused without modifying the base', async t => {
  const f = await fixture(t, ['shell']);
  await put(f.baseRoots.shell, 'keep.txt', 'keep');
  const buffer = await build(f);
  for (const destination of [f.baseRoots.shell, path.join(f.baseRoots.shell, 'inside'), f.directory, path.join(f.directory, 'missing-parent', 'dest')]) {
    await assert.rejects(stage(f, buffer, {destinationRoots: {shell: destination}}), /overlap|exist|parent/i);
    assert.equal(await readFile(path.join(f.baseRoots.shell, 'keep.txt'), 'utf8'), 'keep');
  }
  const alias = path.join(f.directory, 'alias');
  await symlink(f.baseRoots.shell, alias);
  await assert.rejects(stage(f, buffer, {destinationRoots: {shell: path.join(alias, 'inside')}}), /overlap/i);
  await mkdir(f.destinationRoots.shell);
  await put(f.destinationRoots.shell, 'keep.txt', 'already there');
  await assert.rejects(stage(f, buffer), /exist/i);
  assert.equal(await readFile(path.join(f.destinationRoots.shell, 'keep.txt'), 'utf8'), 'already there');
});

test('root mappings must match the package and cannot overlap one another', async t => {
  const f = await fixture(t);
  const buffer = await build(f);
  await assert.rejects(stage(f, buffer, {baseRoots: {shell: f.baseRoots.shell}}), /roots|mapping/i);
  await assert.rejects(stage(f, buffer, {destinationRoots: {...f.destinationRoots, server: f.destinationRoots.shell}}), /overlap/i);
  await assert.rejects(build({...f, targetRoots: {...f.targetRoots, server: f.baseRoots.shell}}), /overlap/i);
  await assert.rejects(build({...f, baseRoots: {...f.baseRoots, unknown: f.directory}}), /root/i);
  await noOutput(f);
});

test('a filesystem failure after creating the first destination removes every newly created root', {skip: process.getuid?.() === 0}, async t => {
  const f = await fixture(t, ['client', 'server']);
  await put(f.targetRoots.client, 'entry', 'client');
  await put(f.targetRoots.server, 'entry', 'server');
  const buffer = await build(f);
  const locked = path.join(f.directory, 'locked');
  await mkdir(locked);
  f.destinationRoots.server = path.join(locked, 'server');
  await chmod(locked, 0o500);
  try {
    await assert.rejects(stage(f, buffer), /EACCES|EPERM|permission/i);
    await noOutput(f);
  } finally {await chmod(locked, 0o700);}
});
