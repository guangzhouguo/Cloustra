type CatalogRow = {id: string; digest: string};
export type CatalogPlan = {
  insert: CatalogRow[];
  reused: string[];
  total: number;
};

const INVALID = 'CODE_CATALOG_INVALID';
const CONFLICT = 'CODE_CATALOG_CONFLICT';
const FULL = 'CODE_CATALOG_FULL';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const KEY_A = 'id';
const KEY_B = 'digest';
const INDEX_RE = /^(?:0|[1-9][0-9]*)$/;

function fail(code: string): never {
  const err = new Error(code) as Error & {code: string};
  err.code = code;
  throw err;
}

function dataKeysOf(value: object): string[] {
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return fail(INVALID);
    if (key !== KEY_A && key !== KEY_B) return fail(INVALID);
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !('value' in d) || d.enumerable !== true) {
      return fail(INVALID);
    }
    keys.push(key);
  }
  return keys;
}

function readRow(value: unknown): CatalogRow {
  if (typeof value !== 'object' || value === null) return fail(INVALID);
  if (Array.isArray(value)) return fail(INVALID);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return fail(INVALID);
  const keys = dataKeysOf(value);
  if (keys.length !== 2) return fail(INVALID);
  const idDesc = Reflect.getOwnPropertyDescriptor(value, KEY_A);
  const digestDesc = Reflect.getOwnPropertyDescriptor(value, KEY_B);
  if (idDesc === undefined || digestDesc === undefined) return fail(INVALID);
  const id = idDesc.value;
  const digest = digestDesc.value;
  if (typeof id !== 'string' || !ID_RE.test(id)) return fail(INVALID);
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return fail(INVALID);
  return {id, digest};
}

function checkArray(value: unknown, maxLength: number, minLength: number): unknown[] {
  if (!Array.isArray(value)) return fail(INVALID);
  // Require the intrinsic Array.prototype directly: no inherited custom
  // iterators (or other tampered intermediates) are ever consulted.
  if (Object.getPrototypeOf(value) !== Array.prototype) return fail(INVALID);

  // Preflight the length before any own-key enumeration.
  const lengthDesc = Reflect.getOwnPropertyDescriptor(value, 'length');
  if (
    lengthDesc === undefined ||
    !('value' in lengthDesc) ||
    lengthDesc.enumerable !== false
  ) {
    return fail(INVALID);
  }
  const len = lengthDesc.value;
  if (typeof len !== 'number' || !Number.isInteger(len)) return fail(INVALID);
  if (len < minLength || len > maxLength) return fail(INVALID);

  const descriptorKeys = Reflect.ownKeys(value);
  let indexCount = 0;
  for (const key of descriptorKeys) {
    if (typeof key !== 'string') return fail(INVALID);
    if (key === 'length') continue;
    if (!INDEX_RE.test(key) || key.length > 10) return fail(INVALID);
    const index = Number(key);
    if (!Number.isSafeInteger(index) || index < 0 || index >= len) {
      return fail(INVALID);
    }
    if (String(index) !== key) return fail(INVALID);
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !('value' in d) || d.enumerable !== true) {
      return fail(INVALID);
    }
    indexCount += 1;
  }
  if (indexCount !== len) return fail(INVALID);
  for (let i = 0; i < len; i += 1) {
    const d = Reflect.getOwnPropertyDescriptor(value, String(i));
    if (d === undefined || !('value' in d) || d.enumerable !== true) {
      return fail(INVALID);
    }
  }
  return value as unknown[];
}

function checkCapacity(capacity: unknown): number {
  if (
    typeof capacity !== 'number' ||
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 256
  ) {
    return fail(INVALID);
  }
  return capacity;
}

function validateAll(existing: unknown[], incoming: unknown[]): {
  oldRows: CatalogRow[];
  newRows: CatalogRow[];
} {
  const oldRows: CatalogRow[] = [];
  const oldIds = new Set<string>();
  for (let i = 0; i < existing.length; i += 1) {
    const row = readRow(existing[i]);
    if (oldIds.has(row.id)) return fail(INVALID);
    oldIds.add(row.id);
    oldRows.push(row);
  }
  const newRows: CatalogRow[] = [];
  const newIds = new Set<string>();
  for (let i = 0; i < incoming.length; i += 1) {
    const row = readRow(incoming[i]);
    if (newIds.has(row.id)) return fail(INVALID);
    newIds.add(row.id);
    newRows.push(row);
  }
  return {oldRows, newRows};
}

export function planCatalogAppend(
  existing: unknown,
  incoming: unknown,
  capacity: unknown = 256,
): CatalogPlan {
  const cap = checkCapacity(capacity);
  const oldArray = checkArray(existing, cap, 0);
  const newArray = checkArray(incoming, 32, 1);
  // Every bounded row is validated before any conflict or capacity decision.
  const {oldRows, newRows} = validateAll(oldArray, newArray);

  const known = new Map<string, string>();
  for (const row of oldRows) known.set(row.id, row.digest);

  const reused: string[] = [];
  const insert: CatalogRow[] = [];
  for (const row of newRows) {
    const prior = known.get(row.id);
    if (prior === undefined) {
      insert.push({id: row.id, digest: row.digest});
      continue;
    }
    if (prior !== row.digest) return fail(CONFLICT);
    reused.push(row.id);
  }

  const total = oldRows.length + insert.length;
  if (total > cap) return fail(FULL);
  return {insert, reused, total};
}
