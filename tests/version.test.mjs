import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/version.mjs', import.meta.url));

function fixture(t, eol = '\n') {
  const cwd = mkdtempSync(join(tmpdir(), 'notes-version-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const files = ['app.json', 'package.json', 'CHANGELOG.md'];
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  const read = name => readFileSync(join(cwd, name), 'utf8');
  const snapshot = () => files.map(read);
  const app = { expo: { version: '1.9.9', android: { package: 'app.quietnotes.local', versionCode: 8 } } };
  write(files[0], JSON.stringify(app, null, 2).replaceAll('\n', eol));
  write(files[1], '{"name":"test","version":"1.9.9","private":true}' + eol);
  write(files[2], [
    '# Changes', '', '## [Unreleased]', '', '- Новый текст', '', '### Исправления', '', '- Таблицы',
    '', '## [1.9.9] - 2024-02-29', '', 'Первый абзац', '', '### Ещё', '', '- Строка',
    '', '## [1.9.8] - 2024-02-28', '', 'Предыдущая версия', '',
  ].join(eol));

  function run(expectSuccess, ...args) {
    const before = snapshot();
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, expectSuccess ? 0 : 1, args.join(' ') + ' ' + result.stderr);
    if (!expectSuccess) assert.ok(result.stderr.trim());
    if (!expectSuccess || args[0] !== 'bump') assert.deepEqual(snapshot(), before);
    return result.stdout;
  }
  return { write, read, snapshot, run };
}

for (const eol of ['\n', '\r\n']) {
  test('check, notes and bump preserve ' + (eol === '\n' ? 'LF' : 'CRLF') + ' and earlier releases', t => {
    const { read, run } = fixture(t, eol);
    run(true, 'check', 'v1.9.9');
    assert.equal(run(true, 'notes'), ['Первый абзац', '', '### Ещё', '', '- Строка', ''].join(eol));
    const old = read('CHANGELOG.md').split('## [1.9.9]')[1];
    run(true, 'bump', '1.10.0');
    run(true, 'check', 'v1.10.0');
    const app = JSON.parse(read('app.json')).expo;
    assert.equal(app.version, '1.10.0');
    assert.equal(app.android.versionCode, 9);
    assert.deepEqual(JSON.parse(read('package.json')), { name:'test', version:'1.10.0', private:true });
    assert.equal(run(true, 'notes'), ['- Новый текст', '', '### Исправления', '', '- Таблицы', ''].join(eol));
    const log = read('CHANGELOG.md');
    assert.ok(log.endsWith('## [1.9.9]' + old));
    assert.match(log.replaceAll(eol, '\n'), /^# Changes\n\n## \[Unreleased\]\n\n## \[1\.10\.0\] - \d{4}-\d\d-\d\d\n\n-/);
    if (eol === '\r\n') assert.ok(!log.replaceAll(eol, '').includes('\n'));
    run(false, 'bump', '1.10.1'); // Empty Unreleased.
  });
}

test('invalid tags and version changes leave the three files intact', t => {
  const { run } = fixture(t);
  run(false, 'check', '1.9.9');
  run(false, 'check', 'v1.9.8');
  for (const version of ['1.9.9', '1.8.99', '1.010.0', '2.0', '2.0.0-rc.1', 'v2.0.0']) {
    run(false, 'bump', version);
  }
  run(false, 'notes', 'v1.9.9');
});

test('reject invalid Android metadata, mismatched versions and incomplete release notes', t => {
  const { run, write, snapshot } = fixture(t);
  const [app, pkg, log] = snapshot();
  const invalid = [
    ['app.json', app.replace('app.quietnotes.local', 'other.app')],
    ['app.json', app.replace('8', '1.5')],
    ['app.json', app.replace('8', '0')],
    ['package.json', pkg.replace('1.9.9', '2.0.0')],
    ['CHANGELOG.md', log.replace('[Unreleased]', '[Unlisted]')],
    ['CHANGELOG.md', log.replace('2024-02-29', '2023-02-29')],
    ['CHANGELOG.md', log.replace('1.9.9', '1.9.7')],
    ['CHANGELOG.md', log.replace(/Первый абзац[\s\S]*?Строка/, '')],
  ];
  for (const [file, value] of invalid) {
    write(file, value);
    run(false, 'check');
    write('app.json', app);
    write('package.json', pkg);
    write('CHANGELOG.md', log);
  }
  run(true, 'check');
});
