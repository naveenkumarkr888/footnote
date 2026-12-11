/** Integration tests use a dedicated database on the compose Postgres (or TEST_DATABASE_URL in CI). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://footnote:footnote@localhost:5433/footnote_test';

export function adminUrl(url: string): { adminUrl: string; dbName: string } {
  const u = new URL(url);
  const dbName = u.pathname.replace(/^\//, '');
  u.pathname = '/postgres';
  return { adminUrl: u.toString(), dbName };
}
