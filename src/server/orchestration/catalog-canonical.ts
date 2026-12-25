import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

function invalid(): never {
  throw Object.assign(new Error('Invalid catalog JSON value'), {
    code: 'CODE_CATALOG_VALUE_INVALID',
  });
}

function validateString(value: string): void {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) invalid();
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      invalid();
    }
  }
}

/** Serialize JSON data with recursively sorted object keys and bounded traversal. */
export function catalogCanonicalJson(value: unknown): string {
  const ancestors = new Set<object>();
  const parts: string[] = [];
  let nodes = 0;
  let bytes = 0;
  function emit(part: string): void {
    bytes += Buffer.byteLength(part, 'utf8');
    if (bytes > 256000) invalid();
    parts.push(part);
  }
  function visit(current: unknown, depth: number): void {
    if (depth > 32 || ++nodes > 10000) invalid();
    if (current === null) { emit('null'); return; }
    switch (typeof current) {
      case 'string':
        validateString(current);
        emit(JSON.stringify(current));
        return;
      case 'boolean':
        emit(current ? 'true' : 'false');
        return;
      case 'number':
        if (!Number.isFinite(current)) invalid();
        emit(JSON.stringify(current));
        return;
      case 'object': break;
      default: invalid();
    }
    const object = current as object;
    if (ancestors.has(object)) invalid();
    const array = Array.isArray(object);
    if (array) {
      const descriptor = Object.getOwnPropertyDescriptor(object, 'length');
      if (!descriptor || !('value' in descriptor)) invalid();
      const length = descriptor.value;
      // Each element needs at least one node after the array itself is counted.
      if (!Number.isInteger(length) || length < 0 || length > 10000 - nodes) invalid();
    } else {
      const prototype = Object.getPrototypeOf(object);
      if (prototype !== null && prototype !== Object.prototype) invalid();
    }
    const keys = Reflect.ownKeys(object);
    const descriptors = new Map<string, PropertyDescriptor>();
    for (const key of keys) {
      if (typeof key !== 'string') invalid();
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor || !('value' in descriptor)) invalid();
      if (!(array && key === 'length') && !descriptor.enumerable) invalid();
      validateString(key);
      descriptors.set(key, descriptor);
    }
    ancestors.add(object);
    if (array) {
      const length = descriptors.get('length')?.value;
      if (!Number.isInteger(length) || length < 0 || length > 10000) invalid();
      if (descriptors.size !== length + 1) invalid();
      for (let i = 0; i < length; i++) {
        if (!descriptors.has(String(i))) invalid();
      }
      emit('[');
      for (let i = 0; i < length; i++) {
        if (i) emit(',');
        visit(descriptors.get(String(i))!.value, depth + 1);
      }
      emit(']');
    } else {
      emit('{');
      const sorted = [...descriptors.keys()].sort();
      for (let i = 0; i < sorted.length; i++) {
        if (i) emit(',');
        const key = sorted[i];
        emit(JSON.stringify(key));
        emit(':');
        visit(descriptors.get(key)!.value, depth + 1);
      }
      emit('}');
    }
    ancestors.delete(object);
  }
  try {
    visit(value, 0);
    return parts.join('');
  } catch {
    return invalid();
  }
}

/** SHA256 of the canonical UTF8 representation. */
export function catalogValueHash(value: unknown): string {
  return createHash('sha256').update(catalogCanonicalJson(value), 'utf8').digest('hex');
}
