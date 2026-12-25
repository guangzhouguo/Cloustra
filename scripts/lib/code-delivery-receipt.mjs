const HEX64 = /^[a-f0-9]{64}$/;
const HEX40 = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const encoder = new TextEncoder();

function requireReviewed(condition) {
  if (!condition) throw new Error('Invalid or unreviewed delivery');
}

function safePath(path) {
  return typeof path === 'string' && path.length <= 200 && path.length > 0 &&
    path.split('/').every(segment => {
      const lower = segment.toLowerCase();
      return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(segment) &&
        !['node_modules', 'constructor', 'prototype', '__proto__', '.git'].includes(lower) &&
        !lower.startsWith('.env') && !lower.startsWith('credentials') && !lower.startsWith('id_rsa');
    });
}

function validBytes(value) {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return encoder.encode(value).length <= 64000;
}

/** Validate reviewed host evidence and return independent final patch records. */
export function validateDelivery(detail, expected) {
  try {
    requireReviewed(expected && typeof expected.profileId === 'string' && expected.profileId.length > 0);
    requireReviewed(typeof expected.baseline === 'string' && HEX40.test(expected.baseline));
    requireReviewed(Array.isArray(expected.paths) && expected.paths.length >= 1 && expected.paths.length <= 16);
    requireReviewed(Array.from(expected.paths).every(safePath));
    const scope = new Set(expected.paths);
    requireReviewed(scope.size === expected.paths.length);

    requireReviewed(detail && typeof detail.id === 'string' && UUID.test(detail.id));
    requireReviewed(detail.status === 'completed' && detail.active === false);
    const final = detail.final;
    requireReviewed(final && final.verified === true && typeof final.digest === 'string' && HEX64.test(final.digest));
    requireReviewed(typeof final.treeHash === 'string' && HEX64.test(final.treeHash));
    const acceptance = detail.acceptance;
    requireReviewed(acceptance && acceptance.decision === 'accept' && acceptance.digest === final.digest);
    requireReviewed(Number.isInteger(acceptance.revision) && acceptance.revision > 0);
    requireReviewed(Array.isArray(detail.commands) && detail.commands.length > 0);
    requireReviewed(Array.from(detail.commands).every(command => command &&
      (command.status === 'completed' || command.status === 'failed') && command.unresolvedFailure === false));

    const preview = detail.preview;
    requireReviewed(preview && preview.profileId === expected.profileId);
    const contract = preview.contract;
    requireReviewed(contract && contract.baseline === expected.baseline && contract.main);
    requireReviewed(contract.workers && typeof contract.workers === 'object' && !Array.isArray(contract.workers));
    const declared = new Set();
    for (const slot of [contract.main, ...Object.values(contract.workers)]) {
      requireReviewed(slot && Array.isArray(slot.writeFiles));
      for (const path of slot.writeFiles) {
        requireReviewed(safePath(path) && scope.has(path));
        declared.add(path);
      }
    }
    requireReviewed(declared.size === scope.size);

    requireReviewed(Array.isArray(detail.diffs));
    const diffs = detail.diffs.filter(diff => diff && diff.actor === 'final-main-tree');
    requireReviewed(diffs.length === 1 && diffs[0].state === 'final-verified');
    const files = diffs[0].files;
    requireReviewed(Array.isArray(files) && files.length >= 1 && files.length <= 16);
    const seen = new Set();
    return Array.from(files).map(file => {
      requireReviewed(file && typeof file === 'object' && !Array.isArray(file));
      const keys = Reflect.ownKeys(file);
      requireReviewed(keys.length === 3 && ['path', 'before', 'after'].every(key => keys.includes(key)));
      requireReviewed(safePath(file.path) && scope.has(file.path) && !seen.has(file.path));
      seen.add(file.path);
      requireReviewed(validBytes(file.before) && validBytes(file.after) && file.before !== file.after);
      return {path: file.path, before: file.before, after: file.after};
    });
  } catch {
    const error = new Error('Invalid or unreviewed delivery');
    error.code = 'DELIVERY_UNREVIEWED';
    throw error;
  }
}
