// log.ts: hard constraint 1 (no chat text in logs) and plan 10.5 (no secrets in logs).

import { afterEach, describe, expect, it } from 'vitest';
import { captureLogs, log, REDACTED, registerSecrets } from '@/src/log';

const CANARY = 'ZQX-canary-7731 my daughter Aisha';
let capture = captureLogs();
afterEach(() => {
  capture.restore();
  capture = captureLogs();
  registerSecrets([]);
});
const printed = () => JSON.stringify(capture.lines);

describe('log', () => {
  it('keeps ids, codes, numbers and booleans', () => {
    log.info('api/chat', 'turn', { requestId: 'c0ffee-1', status: 200, ms: 12, capped: false, band: '3-5' });
    expect(capture.lines).toEqual([
      { level: 'info', ctx: 'api/chat', event: 'turn', fields: { requestId: 'c0ffee-1', status: 200, ms: 12, capped: false, band: '3-5' } }
    ]);
  });

  it.each([
    ['a free-text value in any field', { slot: CANARY }],
    ['a body field', { body: 'ZQX-canary-7731' }],
    ['a text field', { text: 'ZQX-canary-7731' }],
    ['a message field', { message: 'ZQX-canary-7731' }],
    ['a query field', { query: 'ZQX-canary-7731' }],
    ['a cookie field', { cookie: 'ZQX-canary-7731' }],
    ['an overlong value', { id: `ZQX-canary-7731${'x'.repeat(80)}` }]
  ])('redacts %s', (_label, fields) => {
    log.info('api/chat', 'turn', fields);
    expect(printed()).not.toContain('ZQX-canary-7731');
    expect(printed()).toContain(REDACTED);
  });

  it('drops field names that are not plain identifiers', () => {
    log.info('api/chat', 'turn', { [CANARY]: 1 });
    expect(printed()).not.toContain('ZQX-canary-7731');
  });

  it('cuts the query string off a path', () => {
    log.info('out', 'request', { path: '/out/123?s=ZQX-canary-7731&url=https://evil.example' });
    expect(capture.lines[0]?.fields.path).toBe('/out/123');
  });

  it('never prints a registered secret, even in a field that looks safe', () => {
    registerSecrets(['sk-ant-api03-abcdefgh']);
    log.info('model', 'call', { id: 'sk-ant-api03-abcdefgh' });
    expect(printed()).not.toContain('sk-ant-api03-abcdefgh');
  });

  it('logs an error as name, code and file:line frames, never its message', () => {
    const err = Object.assign(new Error(`insert failed: ${CANARY}`), { code: '23514' });
    log.error('api/chat', 'unhandled', err, { requestId: 'r-1' });
    const line = capture.lines[0];
    expect(line?.level).toBe('error');
    expect(line?.fields).toMatchObject({ requestId: 'r-1', error: 'Error', code: '23514' });
    expect(String(line?.fields.at)).toMatch(/log\.spec\.ts:\d+/);
    expect(printed()).not.toContain('ZQX-canary-7731');
    expect(printed()).not.toContain('Aisha');
  });

  it('cleans a context or event that is not a plain label', () => {
    log.info(CANARY, CANARY);
    expect(printed()).not.toContain('ZQX-canary-7731');
  });
});
