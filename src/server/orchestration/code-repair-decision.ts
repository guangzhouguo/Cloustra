export type CodeRepairDecision =
  | 'repair'
  | 'publish'
  | 'stop'
  | 'blocked'
  | 'cancelled';

const RESPONSE_VALUES: ReadonlyArray<string> = ['completed', 'rejected', 'unknown'];
const TEST_VALUES: ReadonlyArray<string> = ['passed', 'failed', 'unknown', 'not_run'];
const REQUIRED_KEYS: ReadonlyArray<string> = [
  'maxRounds',
  'round',
  'response',
  'test',
  'cancelled',
];

function invalid(): never {
  const error = new Error('CODE_REPAIR_INVALID');
  (error as { code?: string }).code = 'CODE_REPAIR_INVALID';
  throw error;
}

function isPlainOrNullProto(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validate(value: unknown): {
  maxRounds: number;
  round: number;
  response: string;
  test: string;
  cancelled: boolean;
} {
  if (!isPlainOrNullProto(value)) invalid();

  const keys = Reflect.ownKeys(value);
  if (keys.length !== REQUIRED_KEYS.length) invalid();
  for (const key of keys) {
    if (typeof key !== 'string') invalid();
    if (!REQUIRED_KEYS.includes(key)) invalid();
  }

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const data: Record<string, unknown> = {};
  for (const key of REQUIRED_KEYS) {
    const descriptor = descriptors[key];
    if (descriptor === undefined) invalid();
    if (!descriptor.enumerable) invalid();
    if (!('value' in descriptor)) invalid();
    data[key] = descriptor.value;
  }

  const maxRounds = data.maxRounds;
  if (typeof maxRounds !== 'number' || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 4) {
    invalid();
  }

  const round = data.round;
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > maxRounds) {
    invalid();
  }

  const response = data.response;
  if (typeof response !== 'string' || !RESPONSE_VALUES.includes(response)) invalid();

  const test = data.test;
  if (typeof test !== 'string' || !TEST_VALUES.includes(test)) invalid();

  const cancelled = data.cancelled;
  if (typeof cancelled !== 'boolean') invalid();

  return { maxRounds, round, response, test, cancelled };
}

export function decideCodeRepair(value: unknown): CodeRepairDecision {
  const { maxRounds, round, response, test, cancelled } = validate(value);

  if (cancelled) return 'cancelled';
  if (response === 'unknown' || test === 'unknown') return 'blocked';
  if (response === 'rejected') return 'stop';
  if (response === 'completed' && test === 'passed') return 'publish';
  if (response === 'completed' && test === 'failed' && round < maxRounds) return 'repair';
  return 'stop';
}
