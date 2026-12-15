// config.ts: environment validation (plan 10.5). Errors name the setting, never its value.

import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, redactedConfig, secretValues } from '@/src/config';

const KEY_A = 'a'.repeat(40);
const KEY_B = 'b'.repeat(40);
const base = { WFK_ENV: 'dev', DATABASE_URL: 'postgres://u:pw-SECRET-123@db:5432/wfk', PUBLIC_ORIGIN: 'https://wfk.example.in' };
const problems = (source: Record<string, string | undefined>, readFile?: (p: string) => string) => {
  try {
    loadConfig(source, readFile);
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error('expected a ConfigError');
};

describe('loadConfig', () => {
  it('accepts a dev config and fills the defaults', () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ env: 'dev', dbMaxConnections: 10, dbStatementTimeoutMs: 5000, appVersion: 'dev' });
    expect(c.anthropicApiKey).toBeUndefined();
    expect(c.ipHashKey.length).toBeGreaterThanOrEqual(32);
  });

  it.each([
    ['no WFK_ENV', { DATABASE_URL: base.DATABASE_URL }, 'WFK_ENV'],
    ['an unknown WFK_ENV', { ...base, WFK_ENV: 'prod' }, 'WFK_ENV'],
    ['no DATABASE_URL', { WFK_ENV: 'dev' }, 'DATABASE_URL'],
    ['a DATABASE_URL that is not postgres', { ...base, DATABASE_URL: 'mysql://x' }, 'DATABASE_URL'],
    ['a bad pool size', { ...base, DB_MAX_CONNECTIONS: '0' }, 'DB_MAX_CONNECTIONS'],
    ['a short hash key', { ...base, IP_HASH_KEY: 'short' }, 'IP_HASH_KEY'],
    ['an S3 endpoint that is not a URL', { ...base, S3_ENDPOINT: 'minio' }, 'S3_ENDPOINT']
  ])('refuses %s', (_label, source, setting) => {
    expect(problems(source).problems.join(' ')).toContain(setting);
  });

  it.each(['staging', 'production'])('requires both hash keys in %s, and refuses the dev-only key', (env) => {
    expect(problems({ ...base, WFK_ENV: env }).problems.join(' ')).toMatch(/IP_HASH_KEY.*DEVICE_HASH_KEY|DEVICE_HASH_KEY.*IP_HASH_KEY/);
    const dev = loadConfig(base).ipHashKey;
    expect(problems({ ...base, WFK_ENV: env, IP_HASH_KEY: dev, DEVICE_HASH_KEY: KEY_B }).problems.join(' ')).toContain('IP_HASH_KEY');
    expect(loadConfig({ ...base, WFK_ENV: env, IP_HASH_KEY: KEY_A, DEVICE_HASH_KEY: KEY_B }).env).toBe(env);
  });

  it('requires https object storage in production only', () => {
    const keys = { IP_HASH_KEY: KEY_A, DEVICE_HASH_KEY: KEY_B, S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'wfk-assets', S3_ACCESS_KEY: 'ak', S3_SECRET_KEY: 'sk' };
    expect(problems({ ...base, ...keys, WFK_ENV: 'production' }).problems.join(' ')).toContain('S3_ENDPOINT');
    expect(loadConfig({ ...base, ...keys, WFK_ENV: 'staging' }).s3Endpoint).toBe('http://minio:9000');
  });

  it('allows the simulated model for load tests everywhere but production', () => {
    const keys = { IP_HASH_KEY: KEY_A, DEVICE_HASH_KEY: KEY_B, PARSER_MODEL_SIMULATED: '1' };
    expect(problems({ ...base, ...keys, WFK_ENV: 'production' }).problems.join(' ')).toContain('PARSER_MODEL_SIMULATED');
    expect(loadConfig({ ...base, ...keys, WFK_ENV: 'staging' }).modelSimulated).toBe(true);
    expect(loadConfig(base).modelSimulated).toBe(false);
  });

  it('requires the bucket and both storage keys with an S3 endpoint, and keeps them out of the log', () => {
    expect(problems({ ...base, S3_ENDPOINT: 'http://minio:9000' }).problems.join(' ')).toMatch(/S3_BUCKET.*S3_ACCESS_KEY.*S3_SECRET_KEY/);
    const c = loadConfig({ ...base, S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'wfk-assets', S3_ACCESS_KEY: 'AKID-SECRET-1', S3_SECRET_KEY: 'sk-SECRET-2' });
    expect(c.s3).toEqual({ bucket: 'wfk-assets', region: 'us-east-1', accessKey: 'AKID-SECRET-1', secretKey: 'sk-SECRET-2' });
    expect(JSON.stringify(redactedConfig(c))).not.toMatch(/SECRET-1|SECRET-2/);
    expect(redactedConfig(c).s3).toBe('set');
    expect(secretValues(c)).toEqual(expect.arrayContaining(['AKID-SECRET-1', 'sk-SECRET-2']));
  });

  it('treats an empty setting as unset', () => {
    const c = loadConfig({ ...base, S3_ENDPOINT: '', CLOUDFLARE_ZONE_ID: '', PUBLIC_ORIGIN: '', ANTHROPIC_API_KEY: '' });
    expect([c.s3Endpoint, c.cdn, c.anthropicApiKey]).toEqual([undefined, undefined, undefined]);
  });

  it('reads a secret from <NAME>_FILE, drops the trailing newline, and lets <NAME> win', () => {
    const files: Record<string, string> = { '/run/secrets/key': 'sk-from-file\n' };
    const read = (p: string) => files[p] ?? '';
    expect(loadConfig({ ...base, ANTHROPIC_API_KEY_FILE: '/run/secrets/key' }, read).anthropicApiKey).toBe('sk-from-file');
    expect(loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-env', ANTHROPIC_API_KEY_FILE: '/run/secrets/key' }, read).anthropicApiKey).toBe(
      'sk-env'
    );
  });

  it('reports an unreadable secret file by name', () => {
    const err = problems({ ...base, ANTHROPIC_API_KEY_FILE: '/nope' }, () => {
      throw new Error('ENOENT /nope');
    });
    expect(err.problems).toEqual(['ANTHROPIC_API_KEY_FILE: cannot read the secret file']);
  });

  it('never puts a value in an error', () => {
    const canary = 'ZQX-canary-7731';
    const err = problems({ WFK_ENV: canary, DATABASE_URL: `mysql://${canary}`, IP_HASH_KEY: canary, S3_ENDPOINT: canary });
    expect(err.message).not.toContain(canary);
    expect(err.problems.join(' ')).not.toContain(canary);
  });
});

describe('PUBLIC_ORIGIN and WFK_DEV_SIGNIN (M2-T03, plan 2.4 and 2.7)', () => {
  const deployedKeys = { IP_HASH_KEY: KEY_A, DEVICE_HASH_KEY: KEY_B };
  const { PUBLIC_ORIGIN: _origin, ...withoutOrigin } = base;

  it.each(['staging', 'production'])('requires PUBLIC_ORIGIN in %s', (env) => {
    expect(problems({ ...withoutOrigin, ...deployedKeys, WFK_ENV: env }).problems).toEqual([`PUBLIC_ORIGIN: is required when WFK_ENV=${env}`]);
  });

  it('leaves PUBLIC_ORIGIN optional in dev and ci, and drops a trailing slash', () => {
    expect(loadConfig({ ...withoutOrigin, WFK_ENV: 'ci' }).publicOrigin).toBeUndefined();
    expect(loadConfig({ ...base, PUBLIC_ORIGIN: 'https://wfk.example.in/' }).publicOrigin).toBe('https://wfk.example.in');
  });

  it.each(['staging', 'production'])('refuses WFK_DEV_SIGNIN=1 in %s, naming the setting only', (env) => {
    expect(problems({ ...base, ...deployedKeys, WFK_ENV: env, WFK_DEV_SIGNIN: '1' }).problems).toEqual([
      `WFK_DEV_SIGNIN: is for dev and ci only and is refused when WFK_ENV=${env}`
    ]);
    expect(loadConfig({ ...base, ...deployedKeys, WFK_ENV: env, WFK_DEV_SIGNIN: '0' }).devSignIn).toBe(false);
  });

  it.each(['dev', 'ci'])('turns the dev sign-in on in %s only when WFK_DEV_SIGNIN=1', (env) => {
    expect(loadConfig({ ...base, WFK_ENV: env }).devSignIn).toBe(false);
    expect(loadConfig({ ...base, WFK_ENV: env, WFK_DEV_SIGNIN: '1' }).devSignIn).toBe(true);
    expect(problems({ ...base, WFK_ENV: env, WFK_DEV_SIGNIN: 'yes' }).problems.join(' ')).toContain('WFK_DEV_SIGNIN');
  });
});

describe('redactedConfig and secretValues', () => {
  it('shows a secret only as set or unset', () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-ant-SECRET-1', WFK_ENV: 'staging', IP_HASH_KEY: KEY_A, DEVICE_HASH_KEY: KEY_B });
    const shown = JSON.stringify(redactedConfig(c));
    for (const secret of ['pw-SECRET-123', 'sk-ant-SECRET-1', KEY_A, KEY_B]) expect(shown).not.toContain(secret);
    expect(redactedConfig(c)).toMatchObject({ env: 'staging', databaseUrl: 'set', anthropicApiKey: 'set', cloudflareApiToken: 'unset' });
    expect(secretValues(c)).toEqual(expect.arrayContaining([base.DATABASE_URL, 'sk-ant-SECRET-1', KEY_A, KEY_B]));
  });
});
