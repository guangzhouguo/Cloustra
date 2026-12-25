// Observe the declared split; this does not measure its benefit or change strategy.
export function observeRoute(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw Object.assign(new Error('Invalid route input'), { code: 'ROUTE_INVALID' });
  }

  const { workerSlots, actual } = input;
  if (!Number.isSafeInteger(workerSlots) || workerSlots < 0 || workerSlots > 4 ||
      (actual !== null && actual !== 'direct' && actual !== 'delegated')) {
    throw Object.assign(new Error('Invalid route input'), { code: 'ROUTE_INVALID' });
  }

  // A declared slot does not establish measured benefit; retain direct until evidence exists.
  const reasons = workerSlots === 0
    ? ['NO_DECLARED_WORKER_SLOT']
    : ['DECLARED_SPLIT_REQUIRES_BENEFIT_VALIDATION'];
  if (workerSlots > 1) reasons.push('PREFER_ONE_WORKER');

  return {
    mode: 'observe',
    recommended: 'direct',
    actual,
    reasons,
    policyVersion: 1,
  };
}
