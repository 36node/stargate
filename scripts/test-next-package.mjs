import { mkdtemp, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'stargate-package-'));
try {
  for (const path of ['app', 'lib', 'proxy.ts', 'next.config.ts', 'tsconfig.json']) {
    await cp(resolve('apps/next-example', path), join(directory, path), { recursive: true });
  }
  const source = JSON.parse(await readFile('apps/next-example/package.json', 'utf8'));
  const version = JSON.parse(await readFile('packages/stargate-sdk/package.json', 'utf8')).version;
  source.dependencies['@36node/stargate-sdk'] = 'file:' + resolve(`artifacts/36node-stargate-sdk-${version}.tgz`);
  source.dependencies['@36node/next-stargate'] = 'file:' + resolve(`artifacts/36node-next-stargate-${version}.tgz`);
  source.devDependencies['@types/node'] = '^24';
  source.devDependencies.typescript = '~6.0.3';
  await writeFile(join(directory, 'package.json'), JSON.stringify(source, null, 2));
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], { cwd: directory, stdio: 'pipe' });
  execFileSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], { cwd: directory, env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'inherit' });
  execFileSync(process.execPath, ['scripts/test-next-example.mjs'], { env: { ...process.env, NEXT_EXAMPLE_DIR: directory }, stdio: 'inherit' });
  console.log('Standalone npm-installed SDK + Next package → production Next.js → Stargate: passed');
} finally {
  await rm(directory, { recursive: true, force: true });
}
