import {constants,createWriteStream,lstat,realpath,readdir,open,mkdir,writeFile,chmod,rm} from './raw-fs.mjs';
import path from 'node:path';
import {createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {gzipSync, gunzipSync} from 'node:zlib';

const FORMAT = 'cloustra-file-delta-v1';
const ROOT_NAMES = new Set(['shell', 'client', 'server']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MiB = 1024 * 1024;
export const DELTA_LIMITS = Object.freeze({
  compressedBytes: 64 * MiB,
  expandedBytes: 128 * MiB,
  changedBytes: 64 * MiB,
  fileBytes: 512 * MiB,
  inventoryBytes: 4 * 1024 * MiB,
  files: 50_000,
  entries: 100_000,
  metadataBytes: 64 * 1024,
  pathBytes: 1024,
});

function fail(message) { throw new Error(`Delta: ${message}`); }
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
function plainObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label} must be a plain object`);
}
function validateJSON(value) {
  const queue = [[value, 0]];
  let nodes = 0;
  while (queue.length) {
    const [item, depth] = queue.pop();
    if (++nodes > 1_000_000 || depth > 32) fail('JSON structure limit exceeded');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (typeof item !== 'object') fail('metadata and manifest must contain only JSON values');
    if (Array.isArray(item)) {
      if (item.length > DELTA_LIMITS.entries) fail('array entry limit exceeded');
      for (let index = 0; index < item.length; index++) queue.push([item[index], depth + 1]);
    } else {
      plainObject(item, 'JSON object');
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
        if (FORBIDDEN_KEYS.has(key)) fail(`unsafe object key: ${key}`);
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail('JSON accessors are not allowed');
        queue.push([descriptor.value, depth + 1]);
      }
      if (Object.getOwnPropertySymbols(item).length) fail('JSON symbol keys are not allowed');
    }
  }
}
function exactKeys(value, expected, label) {
  plainObject(value, label);
  if (canonical(Object.keys(value).sort()) !== canonical([...expected].sort())) fail(`invalid ${label} fields`);
}
function validateMetadata(metadata) {
  plainObject(metadata, 'metadata');
  validateJSON(metadata);
  if (Buffer.byteLength(canonical(metadata)) > DELTA_LIMITS.metadataBytes) fail('metadata size limit exceeded');
  for (const key of ['version', 'buildId']) {
    if (typeof metadata[key] !== 'string' || !metadata[key].trim()) fail(`metadata.${key} must be a nonempty string`);
  }
  if (!['development', 'stable'].includes(metadata.channel)) fail('metadata.channel must be development or stable');
  plainObject(metadata.compatibility, 'metadata.compatibility');
}
function validatePath(relative) {
  if (typeof relative !== 'string' || !relative || Buffer.byteLength(relative) > DELTA_LIMITS.pathBytes
      || /[\\:\x00-\x1f\x7f]/u.test(relative) || relative !== relative.normalize('NFC')) fail('unsafe file path');
  const components = relative.split('/');
  if (components.some(component => !component || component === '.' || component === '..'
      || FORBIDDEN_KEYS.has(component) || Buffer.byteLength(component) > 255
      || /[. ]$/u.test(component))) fail(`unsafe file path: ${relative}`);
}
function validateMode(mode) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) fail('unsafe file permission mode');
}
function validateRoots(roots) {
  if (!Array.isArray(roots) || !roots.length || roots.length > ROOT_NAMES.size
      || roots.some(root => !ROOT_NAMES.has(root))
      || canonical(roots) !== canonical([...new Set(roots)].sort())) fail('invalid or duplicate roots');
}
const identity = entry => `${entry.root}\0${entry.path}`;
const compareEntries = (left, right) => identity(left) < identity(right) ? -1 : identity(left) > identity(right) ? 1 : 0;
function validateInventory(inventory, roots) {
  if (!Array.isArray(inventory) || inventory.length > DELTA_LIMITS.files) fail('inventory file count limit exceeded');
  const files = new Map();
  const folded = new Set();
  const spellings = new Map();
  let total = 0;
  let previous;
  for (const entry of inventory) {
    exactKeys(entry, ['root', 'path', 'size', 'mode', 'sha256'], 'inventory entry');
    if (!roots.includes(entry.root)) fail('unknown inventory root');
    validatePath(entry.path);
    validateMode(entry.mode);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > DELTA_LIMITS.fileBytes
        || (total += entry.size) > DELTA_LIMITS.inventoryBytes) fail('inventory byte limit exceeded');
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)) fail('invalid inventory digest');
    const id = identity(entry);
    const normalized = id.toLowerCase();
    if (folded.has(normalized)) fail('duplicate or case-colliding inventory path');
    if (previous !== undefined && previous >= id) fail('inventory entries must be sorted');
    folded.add(normalized);
    files.set(id, entry);
    previous = id;
  }
  for (const entry of inventory) {
    const components = entry.path.split('/');
    for (let length = 1; length <= components.length; length++) {
      const spelling = `${entry.root}\0${components.slice(0, length).join('/')}`;
      const previousSpelling = spellings.get(spelling.toLowerCase());
      if (previousSpelling !== undefined && previousSpelling !== spelling) fail('case alias collision in inventory path');
      spellings.set(spelling.toLowerCase(), spelling);
    }
    let parent = path.posix.dirname(entry.path);
    while (parent !== '.') {
      if (folded.has(`${entry.root}\0${parent}`.toLowerCase())) fail('inventory file/directory path conflict');
      parent = path.posix.dirname(parent);
    }
  }
  return files;
}
function deriveChanges(base, target) {
  const before = new Map(base.map(entry => [identity(entry), entry]));
  const after = new Map(target.map(entry => [identity(entry), entry]));
  const changes = [];
  for (const entry of target) {
    const old = before.get(identity(entry));
    const item = {root: entry.root, path: entry.path};
    if (!old || old.sha256 !== entry.sha256 || old.size !== entry.size) {
      changes.push({...item, operation: 'write', sha256: entry.sha256});
    } else if (old.mode !== entry.mode) changes.push({...item, operation: 'mode'});
  }
  for (const entry of base) {
    if (!after.has(identity(entry))) changes.push({root: entry.root, path: entry.path, operation: 'delete'});
  }
  return changes.sort(compareEntries);
}
function signingBytes(manifest, blobs) {
  return Buffer.from(canonical({manifest, blobsSha256: hash(canonical(blobs))}));
}
function ed25519Key(input, privateKey) {
  const key = input instanceof KeyObject ? input : privateKey ? createPrivateKey(input) : createPublicKey(input);
  if (key.asymmetricKeyType !== 'ed25519' || key.type !== (privateKey ? 'private' : 'public')) fail('signature key must be Ed25519');
  return key;
}
function decodeBase64(text, limit, label) {
  if (typeof text !== 'string' || text.length > Math.ceil(limit / 3) * 4
      || text.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(text)) fail(`invalid ${label} base64 or size limit`);
  const data = Buffer.from(text, 'base64');
  if (data.length > limit || data.toString('base64') !== text) fail(`invalid ${label} base64 or size limit`);
  return data;
}

/** Verify a gzip/canonical-JSON package without touching disk. Write changes include a data Buffer. */
export function inspectDelta(buffer, publicKey) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > DELTA_LIMITS.compressedBytes) fail('compressed package size limit exceeded');
  let source;
  let envelope;
  try {
    source = new TextDecoder('utf-8', {fatal: true}).decode(gunzipSync(buffer, {maxOutputLength: DELTA_LIMITS.expandedBytes}));
    envelope = JSON.parse(source);
  } catch (cause) { throw new Error('Delta: invalid gzip/JSON package or expanded size limit exceeded', {cause}); }
  validateJSON(envelope);
  if (canonical(envelope) !== source) fail('package JSON must be canonical (duplicate keys are forbidden)');
  exactKeys(envelope, ['manifest', 'blobs', 'signature'], 'package');
  const {manifest, blobs} = envelope;
  exactKeys(manifest, ['format', 'metadata', 'roots', 'base', 'target', 'changes'], 'manifest');
  if (manifest.format !== FORMAT) fail('unsupported package format');
  if (!Array.isArray(blobs) || blobs.length > DELTA_LIMITS.files) fail('blob count limit exceeded');
  const signature = decodeBase64(envelope.signature, 64, 'signature');
  if (signature.length !== 64 || !verify(null, signingBytes(manifest, blobs), ed25519Key(publicKey, false), signature)) fail('signature verification failed');
  validateMetadata(manifest.metadata);
  validateRoots(manifest.roots);
  validateInventory(manifest.base, manifest.roots);
  const target = validateInventory(manifest.target, manifest.roots);
  if (canonical(manifest.changes) !== canonical(deriveChanges(manifest.base, manifest.target))) fail('changes do not match complete inventories');
  const payloads = new Map();
  let bytes = 0;
  let previous;
  for (const blob of blobs) {
    exactKeys(blob, ['sha256', 'data'], 'blob');
    if (typeof blob.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(blob.sha256)
        || (previous !== undefined && previous >= blob.sha256)) fail('invalid or duplicate blob digest');
    const data = decodeBase64(blob.data, DELTA_LIMITS.changedBytes, 'payload');
    if ((bytes += data.length) > DELTA_LIMITS.changedBytes) fail('payload byte limit exceeded');
    if (hash(data) !== blob.sha256) fail('payload digest mismatch');
    payloads.set(blob.sha256, data);
    previous = blob.sha256;
  }
  const used = new Set();
  let changedBytes = 0;
  const changes = manifest.changes.map(change => {
    if (change.operation !== 'write') return {...change};
    const data = payloads.get(change.sha256);
    if (!data || data.length !== target.get(identity(change)).size) fail('missing payload or payload size mismatch');
    if ((changedBytes += data.length) > DELTA_LIMITS.changedBytes) fail('changed file byte limit exceeded');
    used.add(change.sha256);
    return {...change, data};
  });
  if (used.size !== payloads.size) fail('unreferenced blob payload');
  return {manifest, changes};
}

function mappingNames(mapping) {
  plainObject(mapping, 'root mapping');
  validateJSON(mapping);
  const names = Object.keys(mapping).sort();
  validateRoots(names);
  for (const name of names) {
    if (typeof mapping[name] !== 'string' || !path.isAbsolute(mapping[name]) || mapping[name].includes('\0')) fail('root mapping paths must be absolute');
  }
  return names;
}
async function maybeLstat(file) {
  try { return await lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function checkDirectory(info, label) {
  if (info?.isSymbolicLink()) fail(`symlink directory is forbidden: ${label}`);
  if (!info?.isDirectory()) fail(`directory must exist: ${label}`);
  validateMode(info.mode & 0o7777);
}
async function resolveMappings(first, second, destination = false) {
  const names = mappingNames(first);
  if (canonical(names) !== canonical(mappingNames(second))) fail('root mappings must contain matching roots');
  const resolvedFirst = {}, resolvedSecond = {};
  for (const name of names) {
    checkDirectory(await maybeLstat(first[name]), first[name]);
    resolvedFirst[name] = await realpath(first[name]);
    if (destination) {
      const parent = path.dirname(path.resolve(second[name]));
      if (!(await maybeLstat(parent))) fail(`destination parent must exist: ${parent}`);
      const realParent = await realpath(parent);
      checkDirectory(await lstat(realParent), realParent);
      resolvedSecond[name] = path.join(realParent, path.basename(second[name]));
    } else {
      checkDirectory(await maybeLstat(second[name]), second[name]);
      resolvedSecond[name] = await realpath(second[name]);
    }
  }
  const all = [...Object.values(resolvedFirst), ...Object.values(resolvedSecond)].map(value => value.normalize('NFC').toLowerCase());
  for (let left = 0; left < all.length; left++) {
    for (let right = left + 1; right < all.length; right++) {
      const relative = path.relative(all[left], all[right]);
      const reverse = path.relative(all[right], all[left]);
      const inside = value => value === '' || (!value.startsWith(`..${path.sep}`) && value !== '..' && !path.isAbsolute(value));
      if (inside(relative) || inside(reverse)) fail('root mappings overlap');
    }
  }
  if (destination) {
    for (const directory of Object.values(resolvedSecond)) {
      if (await maybeLstat(directory)) fail(`destination already exists: ${directory}`);
    }
  }
  return {names, first: resolvedFirst, second: resolvedSecond};
}
async function openRegular(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) fail(`only regular files are allowed: ${file}`);
    validateMode(info.mode & 0o7777);
    if (info.size > DELTA_LIMITS.fileBytes) fail('file byte limit exceeded');
    return {handle, info};
  } catch (error) { await handle.close(); throw error; }
}
async function inventory(roots) {
  const entries = [];
  let totalBytes = 0;
  let visited = 0;
  async function walk(root, relative) {
    if (++visited > DELTA_LIMITS.entries) fail('filesystem entry limit exceeded');
    const directory = path.join(roots[root], relative);
    checkDirectory(await lstat(directory), directory);
    for (const name of (await readdir(directory)).sort()) {
      const filePath = relative ? `${relative}/${name}` : name;
      validatePath(filePath);
      const file = path.join(roots[root], filePath);
      const info = await lstat(file);
      if (info.isSymbolicLink()) fail(`symlink is forbidden: ${filePath}`);
      if (info.isDirectory()) { await walk(root, filePath); continue; }
      if (!info.isFile()) fail(`only regular files are allowed: ${filePath}`);
      if (entries.length >= DELTA_LIMITS.files) fail('inventory file count limit exceeded');
      const opened = await openRegular(file);
      const digest = createHash('sha256');
      let size = 0;
      try {
        for await (const chunk of opened.handle.createReadStream({autoClose: false})) {
          size += chunk.length;
          if (size > DELTA_LIMITS.fileBytes || totalBytes + size > DELTA_LIMITS.inventoryBytes) fail('inventory byte limit exceeded');
          digest.update(chunk);
        }
        const after = await opened.handle.stat();
        if (after.size !== size || after.size !== opened.info.size || after.mtimeMs !== opened.info.mtimeMs
            || after.ctimeMs !== opened.info.ctimeMs) fail('file changed while computing inventory');
      } finally { await opened.handle.close(); }
      totalBytes += size;
      entries.push({root, path: filePath, size, mode: opened.info.mode & 0o777, sha256: digest.digest('hex')});
    }
  }
  for (const root of Object.keys(roots).sort()) await walk(root, '');
  entries.sort(compareEntries);
  validateInventory(entries, Object.keys(roots));
  return entries;
}

/** Create a signed file delta. Engine/framework roots must be kept outside these mappings. */
export async function createDelta({baseRoots, targetRoots, privateKey, metadata}) {
  validateMetadata(metadata);
  const key = ed25519Key(privateKey, true);
  const roots = await resolveMappings(baseRoots, targetRoots);
  const base = await inventory(roots.first);
  const target = await inventory(roots.second);
  const changes = deriveChanges(base, target);
  const targets = new Map(target.map(entry => [identity(entry), entry]));
  const blobs = new Map();
  let changedBytes = 0;
  for (const change of changes) {
    if (change.operation !== 'write') continue;
    const entry = targets.get(identity(change));
    if ((changedBytes += entry.size) > DELTA_LIMITS.changedBytes) fail('changed file byte limit exceeded');
    if (blobs.has(change.sha256)) continue;
    const {handle} = await openRegular(path.join(roots.second[change.root], change.path));
    // Read at most the inventoried size plus one byte, even if a publisher changes the file.
    let data = Buffer.alloc(entry.size + 1);
    let offset = 0;
    try {
      while (offset < data.length) {
        const {bytesRead} = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      data = data.subarray(0, offset);
    } finally { await handle.close(); }
    if (data.length !== entry.size || hash(data) !== entry.sha256) fail('target changed while creating payload');
    blobs.set(change.sha256, {sha256: change.sha256, data: data.toString('base64')});
  }
  const manifest = {format: FORMAT, metadata: JSON.parse(canonical(metadata)), roots: roots.names, base, target, changes};
  const payloads = [...blobs.values()].sort((left, right) => left.sha256 < right.sha256 ? -1 : 1);
  const signature = sign(null, signingBytes(manifest, payloads), key).toString('base64');
  const source = Buffer.from(canonical({manifest, blobs: payloads, signature}));
  if (source.length > DELTA_LIMITS.expandedBytes) fail('expanded package size limit exceeded');
  const buffer = gzipSync(source, {level: 9});
  if (buffer.length > DELTA_LIMITS.compressedBytes) fail('compressed package size limit exceeded');
  return buffer;
}

/**
 * Build a verified target in absent directories; never mutate the installed base.
 * Parents must exist. Callers own activation, backups, restart, signing and channel policy.
 * The caller must keep these trees quiescent during staging; empty directories are not retained.
 */
export async function verifyDeltaPair({buffer,publicKey,baseRoots,targetRoots}) {
 const {manifest}=inspectDelta(buffer,publicKey);
 const roots=await resolveMappings(baseRoots,targetRoots);
 if(canonical(roots.names)!==canonical(manifest.roots))fail('root mappings do not match package roots');
 if(canonical(await inventory(roots.first))!==canonical(manifest.base))fail('base inventory mismatch');
 if(canonical(await inventory(roots.second))!==canonical(manifest.target))fail('target inventory mismatch');
 return manifest;
}

/** Startup verification needs only the complete signed target, not a retained
 * baseline. A bootstrap can verify shell independently of its running backend. */
export async function verifyDeltaTarget({buffer,publicKey,targetRoots}) {
 const {manifest}=inspectDelta(buffer,publicKey),names=mappingNames(targetRoots);
 if(names.some(name=>!manifest.roots.includes(name)))fail('target roots do not match package roots');
 for(const root of names)checkDirectory(await lstat(targetRoots[root]),targetRoots[root]);
 if(canonical(await inventory(targetRoots))!==canonical(manifest.target.filter(entry=>names.includes(entry.root))))fail('target inventory mismatch');
 return manifest;
}

export {inventory as inventoryRoots};

export async function stageDelta({buffer, publicKey, baseRoots, destinationRoots, expectedCompatibility}) {
  const {manifest, changes} = inspectDelta(buffer, publicKey);
  if (expectedCompatibility === undefined) fail('expected compatibility is required');
  validateJSON(expectedCompatibility);
  if (canonical(expectedCompatibility) !== canonical(manifest.metadata.compatibility)) fail('runtime/dependency compatibility mismatch');
  const roots = await resolveMappings(baseRoots, destinationRoots, true);
  if (canonical(roots.names) !== canonical(manifest.roots)) fail('root mappings do not match package roots');
  if (canonical(await inventory(roots.first)) !== canonical(manifest.base)) fail('base inventory mismatch');
  const writes = new Map(changes.filter(change => change.operation === 'write').map(change => [identity(change), change.data]));
  const created = [];
  try {
    for (const root of roots.names) {
      await mkdir(roots.second[root], {mode: 0o700});
      created.push(roots.second[root]);
    }
    for (const entry of manifest.target) {
      const destination = path.join(roots.second[entry.root], entry.path);
      await mkdir(path.dirname(destination), {recursive: true, mode: 0o700});
      const data = writes.get(identity(entry));
      if (data !== undefined) await writeFile(destination, data, {flag: 'wx', mode: 0o600});
      else {
        const {handle} = await openRegular(path.join(roots.first[entry.root], entry.path));
        try {
          // The extra byte makes growth detectable without allowing an unbounded copy.
          await pipeline(handle.createReadStream({autoClose: false, start: 0, end: entry.size}), createWriteStream(destination, {flags: 'wx', mode: 0o600}));
        } finally { await handle.close(); }
      }
      await chmod(destination, entry.mode);
    }
    if (canonical(await inventory(roots.second)) !== canonical(manifest.target)) fail('staged target inventory mismatch');
    return {manifest, changedBytes: [...writes.values()].reduce((sum, data) => sum + data.length, 0), packageBytes: buffer.length};
  } catch (error) {
    const cleanup = await Promise.allSettled(created.map(directory => rm(directory, {recursive: true, force: true})));
    const failures = cleanup.filter(result => result.status === 'rejected').map(result => result.reason);
    if (failures.length) throw new AggregateError([error, ...failures], 'Delta: staging failed and cleanup was incomplete');
    throw error;
  }
}
