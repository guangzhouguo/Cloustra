import {createHash} from 'node:crypto';

const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function projectFile(file) {
  const projected = clone(file);
  if (!isPlainObject(projected)) return projected;
  const result = {};
  for (const [key, entry] of Object.entries(projected)) {
    if (key === 'before') result.beforeHash = entry === null ? null : sha256(entry);
    else if (key === 'after') result.afterHash = entry === null ? null : sha256(entry);
    else result[key] = entry;
  }
  return result;
}

function projectEffect(receipt, receiptKey) {
  const result = {};
  for (const [key, entry] of Object.entries(receipt)) {
    if (key === 'files') {
      result.files = entry === null ? null : Array.isArray(entry) ? entry.map(projectFile) : clone(entry);
    } else {
      result[key] = clone(entry);
    }
  }
  result.receiptKey = receiptKey;
  result.projectionVersion = 1;
  return result;
}

function projectTest(receipt, receiptKey) {
  const result = {};
  const redact = receipt.state === 'completed' && receipt.passed === true;
  for (const [key, entry] of Object.entries(receipt)) {
    if (redact && (key === 'stdout' || key === 'stderr')) continue;
    result[key] = clone(entry);
  }
  if (redact) {
    const logs = {};
    for (const stream of ['stdout', 'stderr']) {
      const text = typeof receipt[stream] === 'string' ? receipt[stream] : '';
      logs[stream] = {sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8')};
    }
    result.logs = logs;
  }
  result.receiptKey = receiptKey;
  result.projectionVersion = 1;
  return result;
}

export function projectReceipt(tool, value, receiptKey) {
  if (!isPlainObject(value)) return clone(value);
  if (tool === 'code_write' || tool === 'code_patch' || tool === 'code_integrate') return projectEffect(value, receiptKey);
  if (tool === 'code_test') return projectTest(value, receiptKey);
  return clone(value);
}
