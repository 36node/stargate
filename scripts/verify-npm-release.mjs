import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

const version = process.env.VERSION;
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('VERSION must be a stable semver');
const deadline = Date.now() + 15 * 60_000;
const results = [];
for (const name of ['stargate-sdk', 'next-stargate']) {
  const file = `artifacts/36node-${name}-${version}.tgz`;
  const digest = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const expected = digest(await readFile(file));
  while (true) {
    const response = await fetch(`https://registry.npmjs.org/@36node%2f${name}/${version}`, {
      cache: 'no-store', signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) {
      const metadata = await response.json();
      if (metadata.dist?.integrity !== expected) throw new Error(`Integrity mismatch: ${name}`);
      if (!metadata.dist.attestations?.url) throw new Error(`Missing provenance metadata: ${name}`);
      const tarballUrl = new URL(metadata.dist.tarball);
      if (tarballUrl.origin !== 'https://registry.npmjs.org') throw new Error('Unexpected tarball host');
      const tarball = await fetch(tarballUrl, { signal: AbortSignal.timeout(30_000) });
      if (tarball.ok) {
        if (digest(Buffer.from(await tarball.arrayBuffer())) !== expected) throw new Error(`Tarball mismatch: ${name}`);
        results.push({ name: metadata.name, version, integrity: expected, repository: metadata.repository?.url, attestations: metadata.dist.attestations.url });
        console.log(`Public metadata and tarball verified: @36node/${name}@${version}`);
        break;
      }
      if (tarball.status !== 404 && tarball.status < 500) throw new Error(`Tarball HTTP ${tarball.status}: ${name}`);
    } else if (response.status !== 404 && response.status < 500) {
      throw new Error(`Registry HTTP ${response.status}: ${name}`);
    }
    if (Date.now() >= deadline) throw new Error('npm accepted the upload but public downloads are still unavailable. Do not overwrite or republish this version; check npm processing before retrying.');
    console.log(`Waiting for npm processing: @36node/${name}@${version}`);
    await setTimeout(30_000);
  }
}
await writeFile('artifacts/npm-verification.json', JSON.stringify(results, null, 2) + '\n');
