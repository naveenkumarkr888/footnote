import { describe, expect, it } from 'vitest';
import { hashPassword, passwordProblem, verifyPassword } from '../../src/auth/passwords';

describe('password hashing', () => {
  it('uses Argon2id with OWASP parameters and verifies correctly', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(h).toContain('m=19456,t=2,p=1');
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(h, 'wrong horse battery staple')).toBe(false);
  });

  it('treats a corrupt hash as a failed verification, not a crash', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});

describe('passwordProblem', () => {
  it('flags common passwords, passwords containing the email, and low variety', () => {
    expect(passwordProblem('Password123', 'a@b.c')).toMatch(/common/);
    expect(passwordProblem('jdoe-secret-2026', 'jdoe@example.com')).toMatch(/email/);
    expect(passwordProblem('ababababab', 'x@y.z')).toMatch(/variety/);
    expect(passwordProblem('violet-kayak-mirror', 'x@y.z')).toBeNull();
  });
});
