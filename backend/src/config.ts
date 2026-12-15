// Environment validation and startup checks (plan 4.7 layer 3 and 10.5). Web, worker and every CLI that serves or
// changes data call loadConfig() and then startupCheck() before doing anything else.
//
// A secret can come from the variable itself or, on the VPS, from a Docker secret file named by <NAME>_FILE
// (/etc/wfk/secrets/<name>, plan 10.5). Secret values never leave this module except through the returned config,
// and redactedConfig() is the only form of it that may be logged.

import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from './db/client';

export const ENVS = ['dev', 'ci', 'staging', 'production'] as const;
export type WfkEnv = (typeof ENVS)[number];

/** Secret settings: logged only as set or unset. */
const SECRET_KEYS = [
  'DATABASE_URL',
  'ANTHROPIC_API_KEY',
  'IP_HASH_KEY',
  'DEVICE_HASH_KEY',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'CLOUDFLARE_API_TOKEN'
] as const;
type SecretKey = (typeof SECRET_KEYS)[number];

/** Used for the hash keys in dev and ci only, so tests and local runs are repeatable. Refused in staging/production. */
const DEV_ONLY_KEY = 'dev-only-key-not-secret-0000000000000000';

const hashKey = z.string().min(32, { error: 'must be at least 32 characters' });
const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const envSchema = z
  .object({
    WFK_ENV: z.enum(ENVS, { error: `WFK_ENV must be one of ${ENVS.join(', ')}` }),
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, { error: 'DATABASE_URL must be a postgres:// URL' }),
    DB_MAX_CONNECTIONS: positiveInt(10),
    DB_STATEMENT_TIMEOUT_MS: positiveInt(5_000),
    /** Image tag or git sha, set at build time; shown by /api/health. */
    APP_VERSION: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).default('dev'),
    /** Unset means the model is off and every turn uses the rules only. */
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    /** The model is called only when this is '1' and the key is set (plan 6.2 step 6). */
    PARSER_MODEL_ENABLED: z.enum(['0', '1']).default('0'),
    /** Load tests only: a stand-in model with a fixed delay replaces the real one (plan 11.8). Refused in production. */
    PARSER_MODEL_SIMULATED: z.enum(['0', '1']).default('0'),
    IP_HASH_KEY: hashKey.optional(),
    DEVICE_HASH_KEY: hashKey.optional(),
    /** Object storage endpoint (plan 10.6; the client chooses the provider, Q9). Its host joins the egress allowlist. */
    S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { error: 'must be a bucket name' }).optional(),
    S3_REGION: z.string().regex(/^[a-z0-9-]{1,32}$/).default('us-east-1'),
    S3_ACCESS_KEY: z.string().min(1).optional(),
    S3_SECRET_KEY: z.string().min(1).optional(),
    CLOUDFLARE_API_TOKEN: z.string().min(1).optional(),
    CLOUDFLARE_ZONE_ID: z.string().regex(/^[0-9a-f]{32}$/, { error: 'must be a Cloudflare zone id' }).optional(),
    /**
     * The site's public origin (https://host): the only Origin an admin write is accepted from (plan 2.4), and the
     * base of the URLs the CDN purge clears. Required in staging and production.
     */
    PUBLIC_ORIGIN: z
      .url({ protocol: /^https?$/ })
      .refine((u) => new URL(u).origin === u.replace(/\/$/, ''), { error: 'must be an origin only, like https://example.in' })
      .optional(),
    /** Dev and ci only: turns on /api/auth/dev (plan 2.7). A configuration error in staging and production. */
    WFK_DEV_SIGNIN: z.enum(['0', '1']).default('0')
  })
  .superRefine((env, ctx) => {
    const deployed = env.WFK_ENV === 'staging' || env.WFK_ENV === 'production';
    for (const key of ['IP_HASH_KEY', 'DEVICE_HASH_KEY'] as const) {
      if (deployed && !env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `is required when WFK_ENV=${env.WFK_ENV}` });
      if (deployed && env[key] === DEV_ONLY_KEY) ctx.addIssue({ code: 'custom', path: [key], message: 'is the dev-only key' });
    }
    if (deployed && !env.PUBLIC_ORIGIN) ctx.addIssue({ code: 'custom', path: ['PUBLIC_ORIGIN'], message: `is required when WFK_ENV=${env.WFK_ENV}` });
    if (deployed && env.WFK_DEV_SIGNIN === '1') {
      ctx.addIssue({ code: 'custom', path: ['WFK_DEV_SIGNIN'], message: `is for dev and ci only and is refused when WFK_ENV=${env.WFK_ENV}` });
    }
    if (env.S3_ENDPOINT) {
      for (const key of ['S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when S3_ENDPOINT is set' });
      }
    }
    if (env.CLOUDFLARE_API_TOKEN) {
      for (const key of ['CLOUDFLARE_ZONE_ID', 'PUBLIC_ORIGIN'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when CLOUDFLARE_API_TOKEN is set' });
      }
    }
    if (env.WFK_ENV === 'production' && env.PARSER_MODEL_SIMULATED === '1') {
      ctx.addIssue({ code: 'custom', path: ['PARSER_MODEL_SIMULATED'], message: 'is for load tests and is refused in production' });
    }
    if (env.WFK_ENV === 'production' && env.S3_ENDPOINT?.startsWith('http:')) {
      ctx.addIssue({ code: 'custom', path: ['S3_ENDPOINT'], message: 'must be https in production' });
    }
  });

export type Config = {
  env: WfkEnv;
  databaseUrl: string;
  dbMaxConnections: number;
  dbStatementTimeoutMs: number;
  appVersion: string;
  anthropicApiKey: string | undefined;
  /** PARSER_MODEL_ENABLED=1 and a key: the turn may call the model (spend caps permitting). */
  modelEnabled: boolean;
  /** PARSER_MODEL_SIMULATED=1: the stand-in model is used instead (never in production). */
  modelSimulated: boolean;
  ipHashKey: string;
  deviceHashKey: string;
  s3Endpoint: string | undefined;
  /** Set together with s3Endpoint (the schema requires all of them). */
  s3: { bucket: string; region: string; accessKey: string; secretKey: string } | undefined;
  cloudflareApiToken: string | undefined;
  /** Set together with cloudflareApiToken (the schema requires all three). */
  cdn: { zoneId: string; publicOrigin: string } | undefined;
  /** PUBLIC_ORIGIN without a trailing slash; always set in staging and production. Unset: admin writes are refused. */
  publicOrigin: string | undefined;
  /** WFK_DEV_SIGNIN=1 in dev or ci (refused elsewhere at load): /api/auth/dev is served. */
  devSignIn: boolean;
};

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`invalid configuration: ${problems.join('; ')}`);
    this.name = 'ConfigError';
  }
}

type Source = Record<string, string | undefined>;
type ReadFile = (path: string) => string;

/**
 * <NAME> wins over <NAME>_FILE; a file's trailing newline is dropped. An empty value means unset, for every setting
 * (Compose passes `S3_ENDPOINT=` when the env file leaves it blank, and an unused secret is an empty file).
 */
const resolveSecrets = (source: Source, readFile: ReadFile) => {
  const out: Source = Object.fromEntries(Object.entries(source).map(([k, v]) => [k, v === '' ? undefined : v]));
  const problems: string[] = [];
  for (const key of SECRET_KEYS) {
    const file = source[`${key}_FILE`];
    if (!source[key] && file) {
      try {
        out[key] = readFile(file).replace(/\r?\n$/, '');
      } catch {
        problems.push(`${key}_FILE: cannot read the secret file`);
      }
    }
    if (out[key] === '') out[key] = undefined;
  }
  return { values: out, problems };
};

/** Validates the environment. Throws ConfigError naming each bad setting, never echoing a value. */
export const loadConfig = (source: Source = process.env, readFile: ReadFile = (p) => readFileSync(p, 'utf8')): Config => {
  const { values, problems } = resolveSecrets(source, readFile);
  const parsed = envSchema.safeParse(values);
  if (!parsed.success || problems.length) {
    const issues = parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`);
    throw new ConfigError([...problems, ...issues]);
  }
  const e = parsed.data;
  return {
    env: e.WFK_ENV,
    databaseUrl: e.DATABASE_URL,
    dbMaxConnections: e.DB_MAX_CONNECTIONS,
    dbStatementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
    appVersion: e.APP_VERSION,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    modelEnabled: e.PARSER_MODEL_ENABLED === '1' && !!e.ANTHROPIC_API_KEY,
    modelSimulated: e.PARSER_MODEL_SIMULATED === '1',
    ipHashKey: e.IP_HASH_KEY ?? DEV_ONLY_KEY,
    deviceHashKey: e.DEVICE_HASH_KEY ?? DEV_ONLY_KEY,
    s3Endpoint: e.S3_ENDPOINT,
    s3:
      e.S3_ENDPOINT && e.S3_BUCKET && e.S3_ACCESS_KEY && e.S3_SECRET_KEY
        ? { bucket: e.S3_BUCKET, region: e.S3_REGION, accessKey: e.S3_ACCESS_KEY, secretKey: e.S3_SECRET_KEY }
        : undefined,
    cloudflareApiToken: e.CLOUDFLARE_API_TOKEN,
    cdn:
      e.CLOUDFLARE_API_TOKEN && e.CLOUDFLARE_ZONE_ID && e.PUBLIC_ORIGIN
        ? { zoneId: e.CLOUDFLARE_ZONE_ID, publicOrigin: e.PUBLIC_ORIGIN.replace(/\/$/, '') }
        : undefined,
    publicOrigin: e.PUBLIC_ORIGIN?.replace(/\/$/, ''),
    devSignIn: e.WFK_DEV_SIGNIN === '1' && (e.WFK_ENV === 'dev' || e.WFK_ENV === 'ci')
  };
};

/** The values the logger must never print, whatever field they turn up in. */
export const secretValues = (c: Config): string[] =>
  [c.databaseUrl, c.anthropicApiKey, c.ipHashKey, c.deviceHashKey, c.s3?.accessKey, c.s3?.secretKey, c.cloudflareApiToken].filter(
    (v): v is string => typeof v === 'string' && v !== DEV_ONLY_KEY && v.length >= 8
  );

const SECRET_FIELDS: Record<SecretKey, keyof Config> = {
  DATABASE_URL: 'databaseUrl',
  ANTHROPIC_API_KEY: 'anthropicApiKey',
  IP_HASH_KEY: 'ipHashKey',
  DEVICE_HASH_KEY: 'deviceHashKey',
  // The access and secret keys live inside `s3`, which is logged as set or unset as a whole.
  S3_ACCESS_KEY: 's3',
  S3_SECRET_KEY: 's3',
  CLOUDFLARE_API_TOKEN: 'cloudflareApiToken'
};

/** The config as it may be logged: every secret is only 'set' or 'unset'. */
export const redactedConfig = (c: Config): Record<string, string | number> => {
  const secret = new Set<string>(Object.values(SECRET_FIELDS));
  const shown = (key: string, v: unknown): string | number => {
    if (secret.has(key)) return v ? 'set' : 'unset';
    if (typeof v === 'number' || typeof v === 'string') return v;
    if (typeof v === 'boolean') return String(v);
    return 'unset';
  };
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, shown(k, v)]));
};

export type StartupResult = { ok: true } | { ok: false; reason: string };

/**
 * Plan 4.7 layer 3. The process must exit 1 unless:
 * - the database's deployment_env equals WFK_ENV (a staging app never talks to the production database or the
 *   other way round), and
 * - in production, no brand is synthetic or on a reserved test host, and no product is synthetic or carries a
 *   synthetic id (rows that got past the trigger while it was disabled).
 */
export const startupCheck = async (db: Db, env: WfkEnv): Promise<StartupResult> => {
  const row = await db.selectFrom('deployment_env').select('env').executeTakeFirst();
  if (!row) return { ok: false, reason: 'the database has no deployment_env row (run db:init)' };
  if (row.env !== env) return { ok: false, reason: `WFK_ENV=${env} but the database is ${row.env}` };
  if (env !== 'production') return { ok: true };
  const { rows } = await sql<{ brands: number; products: number }>`
    SELECT (SELECT count(*)::int FROM brand
            WHERE synthetic OR url ~* '^https?://[^/]*\\.(example|test|invalid)(/|:|$)') AS brands,
           (SELECT count(*)::int FROM product WHERE synthetic OR legacy_ref LIKE 'syn-%') AS products`.execute(db);
  const found = rows[0] ?? { brands: 0, products: 0 };
  if (found.brands || found.products) {
    return { ok: false, reason: `synthetic data in a production database (${found.brands} brands, ${found.products} products)` };
  }
  return { ok: true };
};
