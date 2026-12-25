import { describe, it, expect } from 'vitest';
import { isAllowedHost, isAllowedOrigin, redactError } from '../src/server/security.js';
describe('local service boundary', () => {
  it('rejects rebinding hosts and deceptive suffixes', () => {
    expect(isAllowedHost('127.0.0.1:4317')).toBe(true);
    expect(isAllowedHost('localhost:4317')).toBe(true);
    expect(isAllowedHost('localhost.attacker.example:4317')).toBe(false);
    expect(isAllowedHost('evil.example')).toBe(false);
    expect(isAllowedHost(undefined)).toBe(false);
  });
  it('requires an exact matching origin when one is supplied', () => {
    expect(isAllowedOrigin('http://127.0.0.1:4317', '127.0.0.1:4317')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:9999', '127.0.0.1:4317')).toBe(false);
    expect(isAllowedOrigin('https://other.example', '127.0.0.1:4317')).toBe(false);
    expect(isAllowedOrigin('null', '127.0.0.1:4317')).toBe(false);
  });
  it('removes credential-shaped values from errors and truncates large diagnostics', () => {
    const result = redactError(new Error('failed Authorization: Bearer abcdef.secret.token and sk-abcdefghijklmnopqrstuvwx'));
    expect(result).not.toContain('abcdefghijklmnopqrstuvwx');
    expect(result).not.toContain('abcdef.secret.token');
    expect(redactError('x'.repeat(9000)).length).toBeLessThanOrEqual(1200);
  });
});
