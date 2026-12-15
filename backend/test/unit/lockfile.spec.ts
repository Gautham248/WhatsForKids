// The lockfile must carry the Linux builds of every platform binary a package declares. npm on a Mac can write a
// lockfile with only the Mac build (esbuild lost its Linux entries this way in M1); `npm ci` on a Linux CI runner or
// image then installs no binary, and everything run through tsx fails ("@esbuild/linux-x64 could not be found").

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
type Entry = { version?: string; optionalDependencies?: Record<string, string> };
const packages = (JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, Entry> }).packages;

/** Where npm would place `name` for the package at `path`: nested under it first, then up the tree. */
const resolve = (path: string, name: string): Entry | undefined => {
  let dir = path;
  for (;;) {
    const hit = packages[`${dir ? `${dir}/` : ''}node_modules/${name}`];
    if (hit) return hit;
    if (!dir) return undefined;
    const at = dir.lastIndexOf('/node_modules/');
    dir = at === -1 ? '' : dir.slice(0, at);
  }
};

const LINUX = /linux-(x64|arm64)(-gnu|-musl)?$|linuxmusl-(x64|arm64)$/;

describe('package-lock.json platform binaries', () => {
  it('every Linux x64 and arm64 binary a package declares has an entry, at the declared version', () => {
    const missing: string[] = [];
    for (const [path, entry] of Object.entries(packages)) {
      for (const [name, version] of Object.entries(entry.optionalDependencies ?? {})) {
        if (!LINUX.test(name)) continue;
        const hit = resolve(path, name);
        if (!hit || hit.version !== version) missing.push(`${path} -> ${name}@${version}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('esbuild has its linux-x64 and linux-arm64 builds (the ones the images and CI use)', () => {
    const version = packages['node_modules/esbuild']?.version;
    expect(version).toBeDefined();
    expect(packages['node_modules/@esbuild/linux-x64']?.version).toBe(version);
    expect(packages['node_modules/@esbuild/linux-arm64']?.version).toBe(version);
  });
});
