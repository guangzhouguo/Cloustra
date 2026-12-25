export interface CodeAssessmentCriterionSummary {
  id: string;
  pass: number;
  fail: number;
  unknown: number;
}

export interface CodeAssessmentSummary {
  reviews: number;
  accepted: number;
  rejected: number;
  criteria: CodeAssessmentCriterionSummary[];
}

function invalid(): never {
  throw Object.assign(new Error('Invalid code assessment summary input'), {
    code: 'CODE_ASSESSMENT_SUMMARY_INVALID',
  });
}

// Read descriptors rather than values so accessors are never invoked.
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object') invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length) invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !keys.includes(key)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) invalid();
    result[key] = descriptor.value;
  }
  return result;
}

function array(value: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) invalid();
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!lengthDescriptor || !('value' in lengthDescriptor)) invalid();
  const length: unknown = lengthDescriptor.value;
  // Bound cardinality before enumerating even a sparse or proxied array.
  if (typeof length !== 'number' || !Number.isInteger(length) || length < min || length > max) invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) invalid();
  const result: unknown[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) invalid();
    result.push(descriptor.value);
  }
  return result;
}

export function summarizeCodeAssessments(records: unknown): CodeAssessmentSummary {
  try {
    const reviews = array(records, 0, 64);
    let accepted = 0;
    let rejected = 0;
    const counts = new Map<string, CodeAssessmentCriterionSummary>();
    for (const entry of reviews) {
      const review = record(entry, ['decision', 'ratings']);
      if (review.decision === 'accept') accepted++;
      else if (review.decision === 'reject') rejected++;
      else invalid();
      const seen = new Set<string>();
      for (const entry of array(review.ratings, 1, 8)) {
        const rating = record(entry, ['criterionId', 'status']);
        const id = rating.criterionId;
        const status = rating.status;
        if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(id) || seen.has(id)) invalid();
        if (status !== 'pass' && status !== 'fail' && status !== 'unknown') invalid();
        seen.add(id);
        const count = counts.get(id) ?? { id, pass: 0, fail: 0, unknown: 0 };
        count[status]++;
        counts.set(id, count);
      }
    }
    return {
      reviews: reviews.length,
      accepted,
      rejected,
      criteria: [...counts.keys()].sort().map(id => ({ ...counts.get(id)! })),
    };
  } catch {
    return invalid();
  }
}
