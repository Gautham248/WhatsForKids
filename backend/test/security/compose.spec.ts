// The dev sign-in switch stays in dev (plan 2.7). docker/compose.dev.yml turns it on, with the dev PUBLIC_ORIGIN, for
// the web service only; docker/compose.yml (staging and production) never mentions it. If those values were copied
// into a staging or production environment anyway, the config check refuses to start. The files are read as text, so
// this needs neither Docker nor a YAML parser; `docker compose config` shows the same (docs/acceptance/m2-manual-check.md).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '@/src/config';

const DOCKER = join(import.meta.dirname, '..', '..', '..', 'docker');
const read = (name: string) => readFileSync(join(DOCKER, name), 'utf8');
const uncommented = (text: string) => text.replace(/#.*$/gm, '');

/** Each top-level service's text (two-space indent under `services:`), comments removed. */
const services = (text: string): Map<string, string> => {
  const body = uncommented(text.slice(text.indexOf('\nservices:\n')));
  const out = new Map<string, string>();
  for (const part of body.split(/\n(?= {2}[a-z][\w-]*:\s*$)/m).slice(1)) {
    const name = /^ {2}([a-z][\w-]*):/.exec(part)?.[1];
    if (name) out.set(name, part.split(/\n(?=\S)/)[0] ?? '');
  }
  return out;
};
const valueIn = (block: string, key: string) => new RegExp(`^\\s+${key}:\\s*"?([^"\\n]*)"?\\s*$`, 'm').exec(block)?.[1];

describe('docker/compose.dev.yml', () => {
  const dev = services(read('compose.dev.yml'));

  it('finds the services it checks', () => {
    expect([...dev.keys()]).toEqual(expect.arrayContaining(['postgres', 'seaweedfs', 'migrate', 'deps', 'web', 'worker']));
  });

  it('turns the dev sign-in on for web, with the local origin, on top of the shared dev environment', () => {
    const web = dev.get('web') ?? '';
    expect(valueIn(web, 'WFK_DEV_SIGNIN')).toBe('1');
    expect(valueIn(web, 'PUBLIC_ORIGIN')).toBe('http://localhost:3100');
    expect(web).toMatch(/environment:\n\s+<<: \*dev-env\n/);
    expect(web).toContain('127.0.0.1:3100:3100');
  });

  it('no other service gets either setting, and the shared dev environment does not carry them', () => {
    for (const [name, block] of dev) {
      if (name === 'web') continue;
      expect([name, /WFK_DEV_SIGNIN|PUBLIC_ORIGIN/.test(block)]).toEqual([name, false]);
    }
    const anchors = uncommented(read('compose.dev.yml')).split('\nservices:\n')[0] ?? '';
    expect(anchors).not.toMatch(/WFK_DEV_SIGNIN|PUBLIC_ORIGIN/);
  });

  it('is a dev environment (the only one besides ci where the switch is honoured)', () => {
    expect(valueIn(read('compose.dev.yml'), 'WFK_ENV')).toBe('dev');
  });
});

describe('docker/compose.yml (staging and production)', () => {
  const text = read('compose.yml');

  it('never sets or passes through WFK_DEV_SIGNIN', () => {
    expect(text).not.toContain('WFK_DEV_SIGNIN');
  });

  it('passes PUBLIC_ORIGIN through from the deployment and has no local origin', () => {
    expect(valueIn(uncommented(text), 'PUBLIC_ORIGIN')).toBe('${PUBLIC_ORIGIN:-}');
    expect(text).not.toMatch(/localhost|127\.0\.0\.1:3100/);
  });
});

describe('the dev web settings outside dev', () => {
  const web = services(read('compose.dev.yml')).get('web') ?? '';
  const devWeb = { WFK_DEV_SIGNIN: valueIn(web, 'WFK_DEV_SIGNIN') ?? '', PUBLIC_ORIGIN: valueIn(web, 'PUBLIC_ORIGIN') ?? '' };
  const keys = { DATABASE_URL: 'postgres://wfk_app:x@localhost:5432/wfk', IP_HASH_KEY: 'i'.repeat(40), DEVICE_HASH_KEY: 'd'.repeat(40) };

  it.each(['staging', 'production'])('%s refuses to start with them', (env) => {
    expect(devWeb.WFK_DEV_SIGNIN).toBe('1');
    expect(() => loadConfig({ ...keys, ...devWeb, WFK_ENV: env })).toThrow(/WFK_DEV_SIGNIN/);
  });

  it.each(['staging', 'production'])('%s starts without the switch (the check is the switch, not the origin)', (env) => {
    expect(loadConfig({ ...keys, PUBLIC_ORIGIN: 'https://wfk.example.in', WFK_ENV: env }).devSignIn).toBe(false);
  });

  it('dev starts with them and serves the dev sign-in', () => {
    const config = loadConfig({ ...keys, ...devWeb, WFK_ENV: 'dev' });
    expect([config.devSignIn, config.publicOrigin]).toEqual([true, 'http://localhost:3100']);
  });
});
