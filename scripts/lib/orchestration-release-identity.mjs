const identityFields = ['pid', 'startedAt', 'command', 'instanceId', 'root', 'dataDir', 'port'];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidIdentity(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Number.isSafeInteger(value.pid) && value.pid > 0
    && typeof value.startedAt === 'string' && value.startedAt.length > 0
    && typeof value.command === 'string' && value.command.length > 0
    && typeof value.instanceId === 'string' && uuidPattern.test(value.instanceId)
    && typeof value.root === 'string' && value.root.startsWith('/')
    && typeof value.dataDir === 'string' && value.dataDir.startsWith('/')
    && Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535;
}

/** Compare independently observed process and HTTP identity before any stop. */
export function assertManagedIdentity(expected, observed) {
  const expectedValid = isValidIdentity(expected);
  const observedValid = isValidIdentity(observed);
  if (!expectedValid || !observedValid) {
    throw Object.assign(new Error('Invalid managed host identity'), { code: 'HOST_IDENTITY_INVALID' });
  }
  if (identityFields.some(field => expected[field] !== observed[field])) {
    throw Object.assign(new Error('Managed host identity mismatch'), { code: 'HOST_IDENTITY_MISMATCH' });
  }
  return true;
}
