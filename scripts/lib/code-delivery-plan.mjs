const MAX_FILES = 16;
const MAX_PATH = 200;
const MAX_BYTES = 64000;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PATCH_KEYS = ['path', 'before', 'after'];
const FORBIDDEN = ['node_modules', 'constructor', 'prototype', '__proto__', '.git'];

function invalid(message) {
  const error = new Error(message);
  error.code = 'DELIVERY_INVALID';
  return error;
}

function conflict(message) {
  const error = new Error(message);
  error.code = 'DELIVERY_CONFLICT';
  return error;
}

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= value.length) return true;
      const next = value.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function checkText(value, label) {
  if (value === null) return;
  if (typeof value !== 'string') throw invalid(label + ' must be null or a string');
  if (hasLoneSurrogate(value)) throw invalid(label + ' contains a lone surrogate');
  if (Buffer.byteLength(value, 'utf8') > MAX_BYTES) throw invalid(label + ' exceeds the UTF8 byte ceiling');
}

function checkPath(path) {
  if (typeof path !== 'string') throw invalid('patch path must be a string');
  if (path.length < 1 || path.length > MAX_PATH) throw invalid('patch path length is out of range');
  if (path.includes('\\') || path.includes('\u0000')) throw invalid('patch path contains a forbidden character');
  const segments = path.split('/');
  for (const segment of segments) {
    if (!SEGMENT.test(segment)) throw invalid('patch path has an unsafe segment');
    const lower = segment.toLowerCase();
    if (FORBIDDEN.includes(lower) || FORBIDDEN.includes(segment)) throw invalid('patch path uses a reserved name');
    if (lower.startsWith('.env')) throw invalid('patch path targets an env file');
    if (lower.startsWith('credentials')) throw invalid('patch path targets credentials');
    if (lower.startsWith('id_rsa')) throw invalid('patch path targets a private key');
  }
  return path;
}

function exactStringKeys(target, allowed, label) {
  const keys = Reflect.ownKeys(target);
  for (const key of keys) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      throw invalid(label + ' has an unexpected own key');
    }
  }
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(target, key)) throw invalid(label + ' is missing ' + key);
  }
  return keys;
}

function checkPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalid('each patch must be a plain object');
  }
  const proto = Object.getPrototypeOf(patch);
  if (proto !== Object.prototype && proto !== null) throw invalid('each patch must be a plain object');
  const keys = exactStringKeys(patch, PATCH_KEYS, 'patch');
  if (keys.length !== PATCH_KEYS.length) throw invalid('patch must have exactly path, before and after');
  const path = checkPath(patch.path);
  checkText(patch.before, 'patch before');
  checkText(patch.after, 'patch after');
  if (patch.before === patch.after) throw invalid('patch before and after are identical');
  return {path, before: patch.before, after: patch.after};
}

function isPlainCurrent(current) {
  if (current === null || typeof current !== 'object' || Array.isArray(current)) return false;
  const proto = Object.getPrototypeOf(current);
  return proto === Object.prototype || proto === null;
}

function checkCurrent(current, paths) {
  if (!isPlainCurrent(current)) throw invalid('current must be a plain object');
  const keys = exactStringKeys(current, paths, 'current');
  if (keys.length !== paths.length) throw invalid('current keys do not match patch paths');
  for (const path of paths) {
    checkText(current[path], 'current value for ' + path);
  }
}

export function planDelivery(files, current) {
  if (!Array.isArray(files)) throw invalid('files must be an array');
  if (files.length < 1 || files.length > MAX_FILES) throw invalid('files length must be between 1 and 16');
  const patches = new Array(files.length);
  const paths = new Array(files.length);
  const seen = new Set();
  for (let i = 0; i < files.length; i += 1) {
    const patch = checkPatch(files[i]);
    if (seen.has(patch.path)) throw invalid('duplicate patch path');
    seen.add(patch.path);
    patches[i] = patch;
    paths[i] = patch.path;
  }
  checkCurrent(current, paths);
  const writes = [];
  const unchanged = [];
  for (const patch of patches) {
    const actual = current[patch.path];
    if (actual !== patch.before && actual !== patch.after) {
      throw conflict('current content does not match patch before or after for ' + patch.path);
    }
    if (actual === patch.after) {
      unchanged.push(patch.path);
    } else {
      writes.push({path: patch.path, before: actual, after: patch.after});
    }
  }
  return {writes, unchanged};
}
