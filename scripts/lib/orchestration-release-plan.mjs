/** Pure host-side compatibility decision; implemented under the frozen code contract. */

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KINDS = ['orchestration', 'catalog', 'product'];

function invalid() {
  return Object.assign(Error('HOST_PLAN_INVALID'), {code: 'HOST_PLAN_INVALID'});
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(object, keys) {
  const own = Object.keys(object);
  if (own.length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) return false;
  }
  return true;
}

export function planManagedRelease(input) {
  if (!isRecord(input)) throw invalid();

  const {action, currentId, targetId, active, unknown, observed, supported} = input;

  if (action !== 'upgrade' && action !== 'rollback') throw invalid();
  if (typeof currentId !== 'string' || !ID_RE.test(currentId)) throw invalid();
  if (typeof targetId !== 'string' || !ID_RE.test(targetId)) throw invalid();
  if (!isNonNegativeSafeInteger(active)) throw invalid();
  if (!isNonNegativeSafeInteger(unknown)) throw invalid();

  if (!Array.isArray(observed)) throw invalid();
  for (const entry of observed) {
    if (!isRecord(entry)) throw invalid();
    if (!KINDS.includes(entry.kind)) throw invalid();
    if (!isNonNegativeSafeInteger(entry.version)) throw invalid();
  }

  if (!isRecord(supported)) throw invalid();
  if (!hasExactKeys(supported, KINDS)) throw invalid();
  for (const kind of KINDS) {
    const versions = supported[kind];
    if (!Array.isArray(versions) || versions.length === 0) throw invalid();
    for (const version of versions) {
      if (!isNonNegativeSafeInteger(version)) throw invalid();
    }
  }

  if (active > 0 || unknown > 0) {
    throw Object.assign(Error('HOST_WORK_UNSETTLED'), {code: 'HOST_WORK_UNSETTLED'});
  }

  for (const entry of observed) {
    const versions = supported[entry.kind];
    if (!versions.includes(entry.version)) {
      throw Object.assign(Error('HOST_SCHEMA_UNSUPPORTED'), {code: 'HOST_SCHEMA_UNSUPPORTED'});
    }
  }

  const same = currentId === targetId;
  return {
    action: same ? 'none' : action,
    from: currentId,
    to: targetId,
    preserveData: true,
    checkpointRequired: !same
  };
}
