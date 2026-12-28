import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';

const applicationId = 'app.quietnotes.local';
const read = file => readFileSync(file, 'utf8');
const ensure = (condition, message) => {
  if (!condition) throw new Error(message);
};

function parseVersion(value) {
  ensure(typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(value),
    'Ожидается версия X.Y.Z без ведущих нулей.');
  return value.split('.').map(BigInt);
}

function changelog(text, version) {
  const sections = [...text.matchAll(/^##[ \t]+([^\r\n]+?)[ \t]*$/gm)];
  const [unreleased, current, previous] = sections;
  ensure(unreleased?.[1] === '[Unreleased]' && sections.filter(h => h[1] === '[Unreleased]').length === 1,
    'История изменений должна начинаться с раздела ## [Unreleased].');
  const release = /^\[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(current?.[1] ?? '');
  ensure(release?.[1] === version, 'Первым выпуском в CHANGELOG.md должен быть ## [' + version + '] - YYYY-MM-DD.');
  const date = new Date(release[2] + 'T00:00:00Z');
  ensure(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === release[2],
    'Некорректная дата выпуска.');
  const from = unreleased.index + unreleased[0].length;
  const pending = text.slice(from, current.index).trim();
  const notes = text.slice(current.index + current[0].length, previous?.index).trim();
  ensure(notes, 'Описание текущего выпуска пусто.');
  return { sections, from, pending, notes, eol: text.includes('\r\n') ? '\r\n' : '\n' };
}

// Keep formatting and unrelated fields intact, and validate the resulting objects before writing.
function update(text, expected, key, value) {
  const pattern = new RegExp('("' + key + '"\\s*:\\s*)(?:"[^"]*"|[\\d.eE+-]+)', 'g');
  const next = text.replace(pattern, (_, prefix) => prefix + JSON.stringify(value));
  ensure(isDeepStrictEqual(JSON.parse(next), expected), 'Неоднозначное поле ' + key + '.');
  return next;
}

function replaceFile(file, content) {
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, content, { flag: 'wx' });
  try {
    renameSync(temp, file);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

function main([command, arg, ...rest]) {
  ensure(['check', 'notes', 'bump'].includes(command) && !rest.length &&
    !(command === 'notes' && arg !== undefined) && !(command === 'bump' && !arg),
    'Использование — node scripts/version.mjs check [vX.Y.Z] | notes | bump X.Y.Z');
  const files = { 'app.json': read('app.json'), 'package.json': read('package.json'), 'CHANGELOG.md': read('CHANGELOG.md') };
  const app = JSON.parse(files['app.json']);
  const pkg = JSON.parse(files['package.json']);
  const android = app.expo?.android;
  ensure(android?.package === applicationId, 'Неверный идентификатор Android в app.json.');
  ensure(Number.isSafeInteger(android.versionCode) && android.versionCode > 0, 'versionCode должен быть положительным целым числом.');
  const version = app.expo.version;
  const parts = parseVersion(version);
  ensure(pkg.version === version, 'Версии app.json и package.json различаются.');
  const log = files['CHANGELOG.md'];
  const { sections, from, pending, notes, eol } = changelog(log, version);

  if (command === 'notes') {
    process.stdout.write(notes + eol);
    return;
  }
  if (command === 'check') {
    ensure(arg === undefined || arg === 'v' + version, 'Ожидается тег v' + version + '.');
    console.log(applicationId, version, 'versionCode', android.versionCode);
    return;
  }

  const next = parseVersion(arg);
  const position = next.findIndex((part, i) => part !== parts[i]);
  ensure(position >= 0 && next[position] > parts[position], 'Новая версия должна быть выше текущей.');
  ensure(pending, 'Заполни раздел Unreleased в CHANGELOG.md.');
  ensure(!sections.some(h => h[1].startsWith('[' + arg + ']')), 'Этот выпуск уже есть в CHANGELOG.md.');
  ensure(Number.isSafeInteger(android.versionCode + 1), 'Нельзя увеличить versionCode.');
  const day = new Date().toISOString().slice(0, 10);
  const header = '## [' + arg + '] - ' + day;
  const newLog = log.slice(0, from) + eol.repeat(2) + header + eol.repeat(2) + pending +
    eol.repeat(2) + log.slice(sections[1].index);
  changelog(newLog, arg);
  pkg.version = app.expo.version = arg;
  const appVersion = update(files['app.json'], app, 'version', arg);
  android.versionCode++;
  const changed = {
    'app.json': update(appVersion, app, 'versionCode', android.versionCode),
    'package.json': update(files['package.json'], pkg, 'version', arg),
    'CHANGELOG.md': newLog,
  };
  const written = [];
  try {
    for (const [file, text] of Object.entries(changed)) {
      replaceFile(file, text);
      written.push(file);
    }
  } catch (error) {
    for (const file of written.reverse()) replaceFile(file, files[file]);
    throw error;
  }
  console.log(version, '→', arg, 'versionCode', android.versionCode);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
