import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

// Rerunning a failed npm job may resume after the SDK was already published.
// Never overwrite or silently accept a registry version with different bytes.
const version = process.env.VERSION;
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('VERSION must be a stable semver');
for (const name of ['stargate-sdk', 'next-stargate']) {
  const file = `artifacts/36node-${name}-${version}.tgz`;
  const integrity = 'sha512-' + createHash('sha512').update(await readFile(file)).digest('base64');
  const response = await fetch(`https://registry.npmjs.org/@36node%2f${name}/${version}`);
  if (response.ok) {
    const existing = await response.json();
    if (existing.dist?.integrity !== integrity) throw new Error(`Published @36node/${name}@${version} differs from the tested package`);
    console.log(`Verified existing @36node/${name}@${version}`);
    continue;
  }
  if (response.status !== 404) throw new Error(`Registry preflight failed: ${response.status}`);
  execFileSync('npm', ['publish', resolve(file), '--access', 'public', '--provenance', '--registry=https://registry.npmjs.org'], { stdio: 'inherit' });
}

// Keep old installations reproducible while directing new users to the SDK.
execFileSync('npm', ['deprecate', '@36node/stargate-next-sdk@*',
  'This package is no longer maintained. Use @36node/stargate-sdk for the current Stargate service; see https://36node.github.io/stargate/ for migration and integration.',
  '--registry=https://registry.npmjs.org'], { stdio: 'inherit' });
