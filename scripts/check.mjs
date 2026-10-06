import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const root = path.resolve('extension');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.minimum_chrome_version, '120');
assert.deepEqual(manifest.permissions, ['storage', 'alarms', 'offscreen']);
assert.deepEqual(manifest.optional_permissions, ['notifications']);
assert.deepEqual(manifest.host_permissions, ['https://pulso-fila-atendimento.isadoracarolinefreit.chatgpt.site/*']);
assert.ok(!manifest.externally_connectable && !manifest.web_accessible_resources);
const walk = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
for (const file of walk(root)) {
  if (!file.endsWith('.js')) continue;
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const source = fs.readFileSync(file, 'utf8');
  assert.ok(!/\beval\s*\(|new\s+Function\s*\(|document\.cookie|chrome\.cookies|console\.(log|error|warn)/.test(source), `Forbidden runtime API/log: ${file}`);
  for (const match of source.matchAll(/(?:import .*? from|import)\s*['"]([^'"]+)['"]/g)) {
    assert.ok(match[1].startsWith('.'), `Nonlocal executable import: ${file}`);
    assert.ok(fs.existsSync(path.resolve(path.dirname(file), match[1])), `Missing import: ${match[1]}`);
  }
}
for (const file of ['offscreen.html', 'offscreen.js', 'sounds/alert.wav', manifest.background.service_worker, manifest.action.default_popup, ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap(x => x.js)]) {
  assert.ok(fs.existsSync(path.join(root, file)), `Missing manifest target: ${file}`);
}
assert.ok(!fs.readFileSync(path.join(root, 'background.js'), 'utf8').includes('./lib/realtime.js'), 'Unverified realtime must remain inactive');
assert.ok(!/https?:\/\//.test(fs.readFileSync(path.join(root, 'popup.html'), 'utf8')), 'Remote popup asset');
console.log('Manifest, local imports, runtime syntax and security boundaries: OK');
