// One runtime per process: validated config, the database pool, the egress fetch and the per-process caches (the
// catalogue snapshot, ops settings, the per-IP limiter) and the model client. Route handlers get it through
// getRuntime(); tests install their own with setRuntime(). Kept on globalThis so `next dev` reloads reuse one pool.

import { systemClock, type Clock } from '@wfk/core/clock';
import type { CatalogueReader, ProductReader, SlotModel } from '@wfk/core/ports';
import { loadConfig, secretValues, type Config } from './config';
import { createDb, type Db } from './db/client';
import { allowedTargets, createEgressFetch, type EgressFetch } from './egress';
import { registerSecrets } from './log';
import { anthropicSlotModel } from './model/haiku';
import { simulatedSlotModel } from './model/simulated';
import { createRateLimiter } from './rate-limit';
import { pgCatalogueReader } from './readers/catalogue';
import { pgProductReader } from './readers/product';
import { s3ObjectStore, type ObjectStore } from './storage';
import { cachedOpsSettings } from './stores/ops-settings';

export type Runtime = {
  config: Config;
  /** The instant every route works at. The system clock; tests fix it. */
  clock: Clock;
  db: Db;
  egress: EgressFetch;
  catalogue: CatalogueReader;
  products: ProductReader;
  /** null when no object storage is configured (photos then answer 503). */
  objects: ObjectStore | null;
  ops: ReturnType<typeof cachedOpsSettings>;
  ipLimiter: ReturnType<typeof createRateLimiter>;
  /** null when the model is switched off in config (no key, or PARSER_MODEL_ENABLED is not 1). */
  model: SlotModel<AbortSignal> | null;
  close: () => Promise<void>;
};

const slot = globalThis as typeof globalThis & { __wfkRuntime?: Runtime };

export const createRuntime = (config: Config, applicationName = 'wfk-web'): Runtime => {
  registerSecrets(secretValues(config));
  const { db, close } = createDb({
    databaseUrl: config.databaseUrl,
    maxConnections: config.dbMaxConnections,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    applicationName
  });
  const egress = createEgressFetch(allowedTargets(config));
  return {
    config,
    clock: systemClock,
    db,
    egress,
    catalogue: pgCatalogueReader(db),
    products: pgProductReader(db),
    objects: config.s3Endpoint && config.s3 ? s3ObjectStore({ endpoint: config.s3Endpoint, s3: config.s3, fetch: egress }) : null,
    ops: cachedOpsSettings(db),
    ipLimiter: createRateLimiter(),
    model: config.modelSimulated
      ? simulatedSlotModel()
      : config.modelEnabled && config.anthropicApiKey
        ? anthropicSlotModel({ apiKey: config.anthropicApiKey, fetch: egress })
        : null,
    close
  };
};

export const getRuntime = (): Runtime => {
  slot.__wfkRuntime ??= createRuntime(loadConfig());
  return slot.__wfkRuntime;
};

/** Tests only: install a runtime (or remove it with undefined). */
export const setRuntime = (runtime: Runtime | undefined) => {
  slot.__wfkRuntime = runtime;
};
