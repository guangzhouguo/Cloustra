type PolicyCriterion = {id: string; label: string; required: boolean};
type Policy = {version: 1; criteria: PolicyCriterion[]};
type Evidence = {kind: 'file'; path: string} | {kind: 'test'; receiptKey: string};
type Rating = {criterionId: string; status: 'pass' | 'fail' | 'unknown'; reason: string; evidence: Evidence[]};
type Assessment = {publicationHash: string; ratings: Rating[]};

function fail(code: string): never {
  const error = new Error(code);
  (error as Error & {code: string}).code = code;
  throw error;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ownKeysExact(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(obj);
  if (keys.length !== expected.length) return false;
  for (const key of keys) {
    if (typeof key !== 'string') return false;
    if (!expected.includes(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || !desc.enumerable || !('value' in desc)) return false;
  }
  for (const key of expected) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || !desc.enumerable || !('value' in desc)) return false;
  }
  return true;
}

function readBag(obj: Record<string, unknown>, expected: readonly string[], code: string): Record<string, unknown> {
  if (!isPlainObject(obj)) fail(code);
  if (!ownKeysExact(obj, expected)) fail(code);
  const out: Record<string, unknown> = {};
  for (const key of expected) out[key] = Object.getOwnPropertyDescriptor(obj, key)!.value;
  return out;
}

function readArray(arr: unknown, min: number, max: number, code: string): unknown[] {
  if (!Array.isArray(arr)) fail(code);
  if (Object.getPrototypeOf(arr) !== Array.prototype) fail(code);
  const lengthDesc = Object.getOwnPropertyDescriptor(arr, 'length');
  if (!lengthDesc || !('value' in lengthDesc)) fail(code);
  const length = lengthDesc.value;
  // Enforce bounds (including empty/undersized) before enumerating own keys.
  if (!Number.isInteger(length) || length < min || length > max) fail(code);
  const keys = Reflect.ownKeys(arr);
  const expected: string[] = ['length'];
  for (let i = 0; i < length; i++) expected.push(String(i));
  if (keys.length !== expected.length) fail(code);
  for (const key of keys) {
    if (typeof key !== 'string') fail(code);
    if (key === 'length') continue;
    if (!/^(0|[1-9][0-9]*)$/.test(key)) fail(code);
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= length) fail(code);
  }
  const out: unknown[] = [];
  for (let i = 0; i < length; i++) {
    const desc = Object.getOwnPropertyDescriptor(arr, String(i));
    if (!desc || !desc.enumerable || !('value' in desc)) fail(code);
    out.push(desc.value);
  }
  return out;
}

function trimmed(value: unknown, min: number, max: number, code: string): string {
  if (typeof value !== 'string') fail(code);
  const t = value.trim();
  if (t.length < min || t.length > max) fail(code);
  return t;
}

const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const COMPONENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const FS_FORBIDDEN = /^(node_modules|\.git|\.env.*|credentials.*|id_rsa.*)$/i;

function validateId(value: unknown, code: string): string {
  if (typeof value !== 'string') fail(code);
  if (!ID_RE.test(value)) fail(code);
  return value;
}

function validatePath(value: unknown, code: string): string {
  if (typeof value !== 'string') fail(code);
  if (value.length < 1 || value.length > 200) fail(code);
  if (/[^\x21-\x7E]/.test(value)) fail(code);
  if (value.startsWith('/') || value.endsWith('/')) fail(code);
  const parts = value.split('/');
  for (const part of parts) {
    if (part.length === 0) fail(code);
    if (part === '.' || part === '..') fail(code);
    if (!COMPONENT_RE.test(part)) fail(code);
    if (FS_FORBIDDEN.test(part)) fail(code);
  }
  return value;
}

function validateEvidence(value: unknown, code: string): Evidence {
  if (!isPlainObject(value)) fail(code);
  const kind = Object.getOwnPropertyDescriptor(value, 'kind');
  if (!kind || !kind.enumerable || !('value' in kind)) fail(code);
  const kindVal = kind.value;
  if (kindVal === 'file') {
    const bag = readBag(value, ['kind', 'path'], code);
    return {kind: 'file', path: validatePath(bag.path, code)};
  }
  if (kindVal === 'test') {
    const bag = readBag(value, ['kind', 'receiptKey'], code);
    return {kind: 'test', receiptKey: trimmed(bag.receiptKey, 1, 300, code)};
  }
  fail(code);
}

function validateRating(value: unknown, code: string): Rating {
  const bag = readBag(value as Record<string, unknown>, ['criterionId', 'status', 'reason', 'evidence'], code);
  const criterionId = validateId(bag.criterionId, code);
  const status = bag.status;
  if (status !== 'pass' && status !== 'fail' && status !== 'unknown') fail(code);
  const reason = trimmed(bag.reason, 1, 2000, code);
  const rawEvidence = readArray(bag.evidence, 0, 8, code);
  const evidence: Evidence[] = [];
  const seen = new Set<string>();
  for (const entry of rawEvidence) {
    const ev = validateEvidence(entry, code);
    const ident = ev.kind === 'file' ? 'file:' + ev.path : 'test:' + ev.receiptKey;
    if (seen.has(ident)) fail(code);
    seen.add(ident);
    evidence.push(ev);
  }
  if ((status === 'pass' || status === 'fail') && evidence.length < 1) fail(code);
  return {criterionId, status, reason, evidence};
}

export function validateCodeAssessmentPolicy(value: unknown): Policy {
  const code = 'CODE_ASSESSMENT_INVALID';
  const bag = readBag(value as Record<string, unknown>, ['version', 'criteria'], code);
  if (bag.version !== 1) fail(code);
  const rawCriteria = readArray(bag.criteria, 1, 8, code);
  const criteria: PolicyCriterion[] = [];
  const ids = new Set<string>();
  for (const entry of rawCriteria) {
    const c = readBag(entry as Record<string, unknown>, ['id', 'label', 'required'], code);
    const id = validateId(c.id, code);
    if (ids.has(id)) fail(code);
    ids.add(id);
    const label = trimmed(c.label, 1, 120, code);
    if (typeof c.required !== 'boolean') fail(code);
    criteria.push({id, label, required: c.required});
  }
  return {version: 1, criteria};
}

export function validateCodeAssessment(policy: unknown, value: unknown, decision: unknown): Assessment {
  const code = 'CODE_ASSESSMENT_INVALID';
  const validPolicy = validateCodeAssessmentPolicy(policy);
  const bag = readBag(value as Record<string, unknown>, ['publicationHash', 'ratings'], code);
  const publicationHash = bag.publicationHash;
  if (typeof publicationHash !== 'string' || !HASH_RE.test(publicationHash)) fail(code);
  const rawRatings = readArray(bag.ratings, validPolicy.criteria.length, validPolicy.criteria.length, code);
  const ratingById = new Map<string, Rating>();
  const allowed = new Set(validPolicy.criteria.map(c => c.id));
  for (const entry of rawRatings) {
    const rating = validateRating(entry, code);
    if (!allowed.has(rating.criterionId)) fail(code);
    if (ratingById.has(rating.criterionId)) fail(code);
    ratingById.set(rating.criterionId, rating);
  }
  const ratings = validPolicy.criteria.map(c => {
    const r = ratingById.get(c.id);
    if (!r) fail(code);
    return r;
  });
  const assessment: Assessment = {publicationHash, ratings};
  if (decision !== 'accept' && decision !== 'reject') fail('CODE_ASSESSMENT_DECISION');
  if (decision === 'accept') {
    for (const c of validPolicy.criteria) {
      if (c.required && ratingById.get(c.id)!.status !== 'pass') fail('CODE_ASSESSMENT_INCOMPLETE');
    }
    return assessment;
  }
  for (const r of ratings) {
    if (r.status === 'fail' || r.status === 'unknown') return assessment;
  }
  fail('CODE_ASSESSMENT_DECISION');
}
