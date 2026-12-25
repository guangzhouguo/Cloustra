type DataRecord = Record<string, unknown>;

function invalid(): never {
  throw Object.assign(new Error('Invalid code assessment feedback'), {code: 'CODE_ASSESSMENT_FEEDBACK_INVALID'});
}

function object(value: unknown): DataRecord {
  if (value === null || typeof value !== 'object') invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  return value as DataRecord;
}

function field(value: DataRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  return descriptor.value;
}

function array(value: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) invalid();
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  if (!length || !Object.hasOwn(length, 'value') || !Number.isInteger(length.value) || length.value < min || length.value > max) invalid();
  const result: unknown[] = [];
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length.value + 1) invalid();
  for (let index = 0; index < length.value; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    result.push(descriptor.value);
  }
  return result;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value)) invalid();
  return value;
}

/** Project the latest review without exposing evidence or reading ignored fields. */
export function codeAssessmentFeedback(records: unknown, taskId: unknown): unknown {
  try {
    const target = identifier(taskId);
    let selected: unknown = null;
    for (const input of array(records, 0, 64)) {
      const record = object(input);
      const reviewId = identifier(field(record, 'id'));
      const recordTaskId = identifier(field(record, 'taskId'));
      if (field(record, 'source') !== 'main-model') invalid();
      const attempt = field(record, 'attempt');
      if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1 || attempt > 16) invalid();
      const decision = field(record, 'decision');
      if (decision !== 'accept' && decision !== 'reject') invalid();
      const publicationHash = field(record, 'publicationHash');
      if (typeof publicationHash !== 'string' || !/^[a-f0-9]{64}$/.test(publicationHash)) invalid();
      const assessment = object(field(record, 'assessment'));
      const seen = new Set<string>();
      const ratings = array(field(assessment, 'ratings'), 1, 8).map(inputRating => {
        const rating = object(inputRating);
        const criterionId = field(rating, 'criterionId');
        if (typeof criterionId !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(criterionId) || seen.has(criterionId)) invalid();
        seen.add(criterionId);
        const status = field(rating, 'status');
        if (status !== 'pass' && status !== 'fail' && status !== 'unknown') invalid();
        const rawReason = field(rating, 'reason');
        if (typeof rawReason !== 'string') invalid();
        const reason = rawReason.trim();
        if (reason.length < 1 || reason.length > 2000) invalid();
        return {criterionId, status, reason};
      });
      if (recordTaskId === target) selected = {source: 'main-model', reviewId, attempt, decision, publicationHash, ratings};
    }
    return selected;
  } catch {
    return invalid();
  }
}
