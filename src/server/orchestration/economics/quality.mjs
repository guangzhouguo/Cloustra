const STATUSES = new Set(['pass', 'fail', 'unknown']);
const REQUIRED_KEYS = ['id', 'source', 'status'];
const REQUIRED_KEY_SET = new Set(REQUIRED_KEYS);

function invalid() {
  return Object.assign(new Error('invalid quality checks'), { code: 'QUALITY_INVALID' });
}

function isPlainNonArrayObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isBoundedNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function hasExactlyRequiredKeys(check) {
  const ownKeys = Reflect.ownKeys(check);
  if (ownKeys.length !== REQUIRED_KEYS.length) return false;
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !REQUIRED_KEY_SET.has(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(check, key);
    if (!descriptor || !descriptor.enumerable) return false;
  }
  return true;
}

function validateCheck(check) {
  if (!isPlainNonArrayObject(check)) throw invalid();
  if (!hasExactlyRequiredKeys(check)) throw invalid();
  const { id, source, status } = check;
  if (!isBoundedNonEmptyString(id)) throw invalid();
  if (!isBoundedNonEmptyString(source)) throw invalid();
  if (typeof status !== 'string' || !STATUSES.has(status)) throw invalid();
  return { id, source, status };
}

export function evaluateQuality(checks) {
  if (!Array.isArray(checks) || checks.length > 64) throw invalid();

  const copied = [];
  const seen = new Set();
  let passed = 0;
  let failed = 0;
  let unknown = 0;

  for (const check of checks) {
    const normalized = validateCheck(check);
    if (seen.has(normalized.id)) throw invalid();
    seen.add(normalized.id);
    if (normalized.status === 'pass') passed += 1;
    else if (normalized.status === 'fail') failed += 1;
    else unknown += 1;
    copied.push(normalized);
  }

  const total = copied.length;
  const score = total === 0 ? 0 : round2((100 * passed) / total);
  const coverage = total === 0 ? 0 : round2((100 * (passed + failed)) / total);
  const accepted = total > 0 && passed === total;

  return {
    version: 1,
    score,
    coverage,
    passed,
    failed,
    unknown,
    accepted,
    checks: copied.map((check) => ({ id: check.id, source: check.source, status: check.status })),
  };
}
