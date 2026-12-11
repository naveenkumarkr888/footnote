import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';

const base = { DATABASE_URL: 'postgres://user:pass@localhost:5432/db' };

describe('loadConfig', () => {
  it('treats empty variables as unset', () => {
    const config = loadConfig({
      ...base,
      GROQ_API_KEY: '',
      GROQ_BASE_URL: '',
      COOKIE_SECURE: '',
      PORT: ' ',
      TRUST_PROXY: '',
    });
    expect(config.GROQ_API_KEY).toBeUndefined();
    expect(config.GROQ_BASE_URL).toBeUndefined();
    expect(config.PORT).toBe(4000);
    expect(config.TRUST_PROXY).toBe(1);
  });

  it('fails fast with a readable message', () => {
    expect(() => loadConfig({ ...base, PORT: 'eighty' })).toThrow(/PORT/);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is required/);
  });
});
