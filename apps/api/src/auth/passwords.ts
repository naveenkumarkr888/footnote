import { hash, verify } from '@node-rs/argon2';

// OWASP Password Storage Cheat Sheet: Argon2id, m=19 MiB, t=2, p=1.
// Argon2id is the library default (its Algorithm enum is a const enum we can't
// import under isolatedModules); a unit test asserts hashes are $argon2id$.
const OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | null = null;

/**
 * Burn the same CPU time as a real verification when the account doesn't
 * exist, so response timing doesn't reveal which emails are registered.
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('footnote-timing-equalizer');
  await verifyPassword(await dummyHash, password);
}

/** A short list of the most common long passwords. Length rules already reject the short ones. */
const COMMON = new Set([
  'password123',
  'password1234',
  'password12345',
  '1234567890',
  '12345678910',
  'qwertyuiop',
  'qwerty12345',
  'qwerty123456',
  '1q2w3e4r5t',
  'iloveyou123',
  'abcdefghij',
  'abc1234567',
  'football123',
  'baseball123',
  'welcome123',
  'letmein123',
  'administrator',
  'passw0rd123',
  'princess123',
  '0987654321',
  '1111111111',
  'aaaaaaaaaa',
  'changeme123',
]);

export function passwordProblem(password: string, email: string): string | null {
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'That password is too common. Choose something less guessable.';
  const local = email.split('@')[0] ?? '';
  if (local.length >= 4 && lower.includes(local.toLowerCase())) {
    return "Your password shouldn't contain your email address.";
  }
  if (new Set(password).size < 4) return 'Use a password with more variety.';
  return null;
}
