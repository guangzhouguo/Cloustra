import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

function parts(version) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected a numeric X.Y.Z version, got ' + version);
  return version.split('.').map(BigInt);
}

export function nextVersion(versions) {
  assert.ok(versions.length, 'Missing version baseline');
  const [major, minor, patch] = versions.map(parts).reduce((max, value) => {
    for (let i = 0; i < 3; i++) {
      if (max[i] !== value[i]) return max[i] > value[i] ? max : value;
    }
    return max;
  });
  return {max: [major, minor, patch].join('.'), next: [major, minor, patch + 1n].join('.')};
}

export function verifyVersion(expected, manifest, lock) {
  assert.deepEqual([manifest.version, lock.version, lock.packages?.['']?.version],
    [expected, expected, expected], 'Expected all three root product versions to be ' + expected);
}

const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();

function run() {
  const {values} = parseArgs({options: {check: {type: 'boolean'}, source: {type: 'string'}}});
  // Only live remote heads count. Local tracking refs can survive a branch deletion.
  const refs = new Map();
  for (const line of git('ls-remote', '--heads', 'origin', 'develop', 'dev/*').split('\n')) {
    const [sha, ref] = line.split('\t');
    if (ref) refs.set(ref.slice('refs/heads/'.length), sha);
  }
  assert.ok(refs.has('develop'), 'Missing origin/develop');
  // A personal branch may already point at this PR's version bump.
  if (values.source !== undefined) {
    const match = /^(dev\/.+)@([0-9a-f]{40})$/.exec(values.source);
    assert.ok(match, 'Expected --source dev/<branch>@<full pre-bump commit>');
    const [, branch, before] = match;
    assert.equal(refs.get(branch), git('rev-parse', 'HEAD'), 'Recheck the exact PR head');
    git('merge-base', '--is-ancestor', before, 'HEAD');
    refs.set(branch, before);
  }

  const versions = new Map();
  for (const [branch, sha] of refs) {
    if (!versions.has(sha)) {
      const manifest = JSON.parse(git('show', sha + ':package.json'));
      versions.set(sha, manifest.version);
    }
  }
  const {max, next} = nextVersion([...versions.values()]);
  console.log('develop', versions.get(refs.get('develop')), '·', refs.size - 1, 'dev branches');
  for (const [branch, sha] of refs) {
    if (versions.get(sha) === max) console.log('max', max, branch, sha);
  }
  console.log('next', next);
  if (values.check) {
    const read = path => JSON.parse(readFileSync(path, 'utf8'));
    verifyVersion(next, read('package.json'), read('package-lock.json'));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
