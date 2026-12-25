export interface CodeRepairFeedback {
  round: number;
  receiptKey: string;
  treeHash: string;
  state: 'completed' | 'unknown';
  passed: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

function invalid(): never {
  throw Object.assign(new Error('Invalid code repair feedback'), {
    code: 'CODE_REPAIR_FEEDBACK_INVALID',
  });
}

export function codeRepairFeedback(value: unknown): CodeRepairFeedback {
  if (typeof value !== 'object' || value === null) invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();

  // Inspect descriptors so accessors cannot supply or execute evidence.
  const read = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid();
    return descriptor.value;
  };
  const round = read('round');
  const receiptKey = read('receiptKey');
  const treeHash = read('treeHash');
  const state = read('state');
  const passed = read('passed');
  const exitCode = read('exitCode');
  const stdout = read('stdout');
  const stderr = read('stderr');

  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > 4) invalid();
  if (typeof receiptKey !== 'string' || receiptKey.length === 0 || receiptKey.length > 300) invalid();
  if (typeof treeHash !== 'string' || !/^[0-9a-f]{64}$/.test(treeHash)) invalid();
  if (state !== 'completed' && state !== 'unknown') invalid();
  if (typeof passed !== 'boolean') invalid();
  if (exitCode !== null && (typeof exitCode !== 'number' || !Number.isInteger(exitCode) || exitCode < -255 || exitCode > 255)) invalid();
  if (typeof stdout !== 'string' || typeof stderr !== 'string') invalid();
  if (passed && (state !== 'completed' || exitCode !== 0)) invalid();

  return {
    round, receiptKey, treeHash, state, passed, exitCode,
    stdout: stdout.slice(0, 8000),
    stderr: stderr.slice(0, 2000),
    truncated: stdout.length > 8000 || stderr.length > 2000,
  };
}
