// Worker queues and schedules (plan 6.9, 6.5, 8.6, T17). Times are India time.

import type { ScheduleOptions } from 'pg-boss';

export const QUEUES = {
  csvImport: 'csv.import',
  salesImport: 'sales.import',
  sweep: 'catalogue.sweep',
  cdnPurge: 'cdn.purge',
  retention: 'retention.purge'
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Retries with backoff: a failed purge or a storage outage is retried; the work itself is idempotent. */
export const QUEUE_OPTIONS: Record<QueueName, { retryLimit: number; retryDelay: number; retryBackoff: boolean; expireInSeconds: number }> = {
  'csv.import': { retryLimit: 3, retryDelay: 30, retryBackoff: true, expireInSeconds: 600 },
  'sales.import': { retryLimit: 3, retryDelay: 30, retryBackoff: true, expireInSeconds: 600 },
  'catalogue.sweep': { retryLimit: 3, retryDelay: 300, retryBackoff: true, expireInSeconds: 900 },
  'cdn.purge': { retryLimit: 10, retryDelay: 30, retryBackoff: true, expireInSeconds: 120 },
  'retention.purge': { retryLimit: 3, retryDelay: 300, retryBackoff: true, expireInSeconds: 900 }
};

const IST = 'Asia/Kolkata';
export const SCHEDULES: { name: QueueName; cron: string; options: ScheduleOptions }[] = [
  // Nightly jobs that were missed while the worker was down run once when it is back.
  { name: QUEUES.sweep, cron: '0 1 * * *', options: { tz: IST, missed: 'once' } },
  { name: QUEUES.retention, cron: '0 2 * * *', options: { tz: IST, missed: 'once' } },
  { name: QUEUES.cdnPurge, cron: '*/30 * * * * *', options: { tz: IST, precision: 'second' } }
];
