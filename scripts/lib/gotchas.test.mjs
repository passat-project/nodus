// Тесты стража гигиены `docs/gotchas/`: синтетические сценарии лимитов/ссылок
// и сквозная проверка реального каталога `docs/gotchas/` в репозитории.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { GOTCHAS_LIMITS, validateGotchas } from './gotchas.mjs';

/** Строит минимальный индексный README с перечисленными областями. */
const readmeWith = (files) =>
  `# Ловушки\n\n| Файл | Область |\n| --- | --- |\n${files.map((f) => `| [${f}](${f}) | Область |`).join('\n')}\n`;

/** Строит корректный файл области с тремя короткими записями. */
const validArea = (title = 'Область') =>
  `# ${title}\n\n- **Пункт 1:** короткий механизм.\n- **Пункт 2:** короткий механизм.\n- **Пункт 3:** короткий механизм.\n`;

/** Возвращает только блокирующие проверки результата `validateGotchas`. */
const fails = (result) => result.results.filter((item) => item.status === 'FAIL');

test('корректный каталог gotchas проходит без блокеров', () => {
  const result = validateGotchas({
    readmeText: readmeWith(['alpha.md']),
    files: [{ filename: 'alpha.md', text: validArea() }],
  });
  assert.deepEqual(fails(result), []);
  assert.equal(result.stats.totalBullets, 3);
});

test('незарегистрированный файл и битая ссылка в README блокируются', () => {
  const result = validateGotchas({
    readmeText: readmeWith(['ghost.md']),
    files: [{ filename: 'orphan.md', text: validArea() }],
  });
  const indexFail = fails(result).find((item) => item.name.includes('README.md'));
  assert.ok(indexFail);
  assert.equal(indexFail.details.length, 2);
});

test('превышение потолка размера файла блокируется', () => {
  const huge = `# Огромный\n\n${'- **Запись:** текст.\n'.repeat(1000)}`;
  assert.ok(Buffer.byteLength(huge, 'utf8') > GOTCHAS_LIMITS.maxFileBytes);
  const result = validateGotchas({
    readmeText: readmeWith(['huge.md']),
    files: [{ filename: 'huge.md', text: huge }],
  });
  assert.ok(fails(result).some((item) => item.name.includes('Размер файлов')));
});

test('простыня-буллит > 800 знаков блокируется', () => {
  const longBullet = `- **Простыня:** ${'а'.repeat(GOTCHAS_LIMITS.maxBulletChars)}`;
  const result = validateGotchas({
    readmeText: readmeWith(['long.md']),
    files: [{ filename: 'long.md', text: `# Длинный\n\n${longBullet}\n` }],
  });
  assert.ok(fails(result).some((item) => item.name.includes('Плотность записей')));
});

test('дневники раундов, NodusProd, CRLF и битые перекрёстные ссылки блокируются', () => {
  const badText =
    '# Плохой\r\n\r\n- **Баг раунда 4:** путь D:\\NodusProd и [ссылка](missing.md).\r\n';
  const result = validateGotchas({
    readmeText: readmeWith(['bad.md']),
    files: [{ filename: 'bad.md', text: badText }],
  });
  const names = fails(result).map((item) => item.name);
  assert.ok(names.some((name) => name.includes('ссылки')));
  assert.ok(names.some((name) => name.includes('LF')));
  assert.ok(names.some((name) => name.includes('дневников')));
});

test('реальный каталог docs/gotchas/ в репозитории проходит стража без блокеров', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const gotchasDir = resolve(repoRoot, 'docs/gotchas');
  const readmeText = readFileSync(resolve(gotchasDir, 'README.md'), 'utf8');
  const files = readdirSync(gotchasDir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((filename) => ({ filename, text: readFileSync(resolve(gotchasDir, filename), 'utf8') }));

  const result = validateGotchas({ readmeText, files });
  const blockers = fails(result);
  assert.deepEqual(blockers, [], `Блокеры в docs/gotchas/: ${JSON.stringify(blockers)}`);
});
