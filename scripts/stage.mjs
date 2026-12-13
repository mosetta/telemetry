import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const [phase, stage] = process.argv.slice(2);
const domain = new Map([['stage-cf', 'mosetta.dev'], ['stage-vps', 'mosetta.link']]).get(stage);
assert.ok(domain && ['prepare', 'publish', 'verify'].includes(phase), 'Expected prepare|publish|verify and stage-cf|stage-vps');
const api = 'https://api.' + domain;
const cabinet = 'https://platform.' + domain;
const base = 'https://code.' + domain + '/projects/platform/';
const read = async (path) => JSON.parse(await fs.readFile(path, 'utf8'));
const pkg = await read('package.json');
const release = pkg.name + '@' + pkg.version;
const pub = 'dist/public/' + release;
const cli = (...args) => execFileSync('pnpm', ['exec', 'mosetta', ...args], { stdio: 'inherit' });

async function fetchFile(key) {
  const response = await fetch(base + key, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, key);
  return Buffer.from(await response.arrayBuffer());
}

if (phase === 'prepare') {
  cli('build', '--root', '.', '--released', base + 'index.json', '--no-showcase');
}
const manifest = await read(pub + '/manifest.json');
assert.equal(manifest.release, pkg.version);
execFileSync(process.execPath, ['test/verifyBuild.mjs', 'dist'], { stdio: 'inherit' });

if (phase === 'publish') {
  assert.ok(process.env.MOSETTA_TOKEN, 'Provide a staging operator credential');
  const args = ['push', '--root', '.', '--target', stage, '--target-path', 'platform', '--cabinet', cabinet, '--api', api, '--no-build'];
  process.env.MOSETTA_AUTH_ORIGINS = [cabinet, api].join(',');
  // A repeat may reuse identical bindings only. Check both the public and private release before writing.
  cli(...args, '--check');
  cli(...args);
}

if (phase !== 'prepare') {
  for (let attempt = 0; ; attempt++) {
    const remote = JSON.parse(await fetchFile('index.json')).palettes[pkg.name];
    if (remote?.latest === pkg.version) break;
    if (attempt === 5) throw new Error(`The catalog has ${remote?.latest} instead of ${release}`);
    await wait(2000);
  }
  for (const file of ['manifest.json', 'site-pages.json']) {
    const bytes = await fetchFile(release + '/' + file);
    assert.ok(bytes.equals(await fs.readFile(pub + '/' + file)), `Mismatched public file ${file}`);
  }
}
console.log(`${release} ${phase} succeeded on ${stage}.`);
