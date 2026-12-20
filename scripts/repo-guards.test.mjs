/**
 * Регрессионные тесты защитных механизмов публичного репозитория (#1706):
 * 1) `.gitleaks.toml` — защита от OR-обхода allowlist'ов в Gitleaks v8 и живой прогон;
 * 2) `guard-local-only.mjs` — защита от публикации кириллических/регистронезависимых путей
 *    из `docs/product/interviews/` и `.tmp-audit/`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findLocalOnlyOffenders, parseNullDelimitedPaths } from './guard-local-only.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GITLEAKS_CONFIG = join(REPO_ROOT, '.gitleaks.toml');

/** Проверяет, доступен ли бинарь `gitleaks` в PATH текущего окружения. */
function resolveGitleaksBin() {
  const bin = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
  const probe = spawnSync(bin, ['version'], { encoding: 'utf8', shell: false });
  return probe.status === 0 ? bin : null;
}

describe('.gitleaks.toml — защита от обхода allowlist (W17-20)', () => {
  it('каждый [[allowlists]] с paths и regexes задаёт condition = AND', () => {
    const raw = readFileSync(GITLEAKS_CONFIG, 'utf8');
    const blocks = raw.split(/^\[\[allowlists\]\]/m).slice(1);
    assert.ok(blocks.length >= 5, 'Ожидается минимум 5 блоков [[allowlists]]');

    for (const [idx, block] of blocks.entries()) {
      const hasPaths = /^\s*paths\s*=/m.test(block);
      const hasRegexes = /^\s*regexes\s*=/m.test(block);
      if (hasPaths && hasRegexes) {
        assert.match(
          block,
          /^\s*condition\s*=\s*['"]AND['"]/m,
          `Блок [[allowlists]] #${idx + 1} содержит paths и regexes, но не задаёт condition = 'AND'`,
        );
        assert.match(
          block,
          /^\s*targetRules\s*=\s*\[/m,
          `Блок [[allowlists]] #${idx + 1} содержит paths и regexes без targetRules (gitleaks dir пропустит файлы целиком через shouldSkipPath)`,
        );
      }
    }
  });

  it('исключение docs/pr-assets/ ограничено только бинарными расширениями изображений', () => {
    const raw = readFileSync(GITLEAKS_CONFIG, 'utf8');
    assert.match(
      raw,
      /\^docs\/pr-assets\/\.\*\\\.\(\?:png\|jpe\?g\|webp\|gif\)\$/,
      'Исключение docs/pr-assets/ должно разрешать только файлы изображений',
    );
  });

  it('ловит секрет в docs/test.md и в *.test.ts при реальном запуске gitleaks', (t) => {
    const bin = resolveGitleaksBin();
    if (!bin) {
      t.skip('gitleaks не установлен в PATH (проверяется в CI джобе secrets)');
      return;
    }

    // Собираем синтетический токен частями (без stopwords вроде example), чтобы сам тест не триггерил gitleaks.
    const fakeWebhook = [
      'https://b24.corp.invalid',
      'rest',
      '42',
      'k9m2p7q4w8x3z6v1n5b8c2d9',
      '',
    ].join('/');
    const workDir = mkdtempSync(join(tmpdir(), 'nodus-gitleaks-test-'));
    try {
      mkdirSync(join(workDir, 'docs'), { recursive: true });
      mkdirSync(join(workDir, 'src'), { recursive: true });

      const docPath = join(workDir, 'docs', 'test.md');
      const testPath = join(workDir, 'src', 'sample.test.ts');
      writeFileSync(docPath, `# Пример\nurl = ${fakeWebhook}\n`, 'utf8');
      writeFileSync(testPath, `const leak = '${fakeWebhook}';\n`, 'utf8');

      // Проверяем отдельно каждый файл, чтобы гарантировать поимку в обеих зонах.
      for (const rel of ['docs/test.md', 'src/sample.test.ts']) {
        const oneDir = mkdtempSync(join(tmpdir(), 'nodus-gl-one-'));
        try {
          const target = join(oneDir, rel);
          mkdirSync(resolve(target, '..'), { recursive: true });
          writeFileSync(target, `secret = ${fakeWebhook}\n`, 'utf8');
          const res = spawnSync(bin, ['dir', '.', '--config', GITLEAKS_CONFIG, '--no-banner'], {
            cwd: oneDir,
            encoding: 'utf8',
            shell: false,
          });
          assert.equal(
            res.status,
            1,
            `gitleaks должен поймать секрет в ${rel}, но вернул status=${res.status}`,
          );
        } finally {
          rmSync(oneDir, { recursive: true, force: true });
        }
      }

      // Легитимный плейсхолдер в docs/ и фикстура в *.test.ts должны пропускаться.
      const cleanDir = mkdtempSync(join(tmpdir(), 'nodus-gl-clean-'));
      try {
        mkdirSync(join(cleanDir, 'docs'), { recursive: true });
        mkdirSync(join(cleanDir, 'src'), { recursive: true });
        writeFileSync(
          join(cleanDir, 'docs', 'guide.md'),
          'Пример: https://portal.example/rest/1/<token>/ и auth[ap]=<token>\n',
          'utf8',
        );
        writeFileSync(
          join(cleanDir, 'src', 'env.test.ts'),
          `const JWT_SECRET = '${'env-test-secret-key-' + 'min-32-chars-long'}';\n`,
          'utf8',
        );
        const res = spawnSync(bin, ['dir', '.', '--config', GITLEAKS_CONFIG, '--no-banner'], {
          cwd: cleanDir,
          encoding: 'utf8',
          shell: false,
        });
        assert.equal(
          res.status,
          0,
          `Легитимные allowlist-значения не должны блокироваться: ${res.stderr}`,
        );
      } finally {
        rmSync(cleanDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('guard-local-only.mjs — защита кириллицы и локальных каталогов (W17-21)', () => {
  it('корректно разбирает NUL-разделённый вывод git с кириллицей и пробелами', () => {
    const raw =
      'docs/product/interviews/Директор — 2026.md\0docs/product/vision.md\0.tmp-audit/2026-12-19/report.md\0';
    assert.deepEqual(parseNullDelimitedPaths(raw), [
      'docs/product/interviews/Директор — 2026.md',
      'docs/product/vision.md',
      '.tmp-audit/2026-12-19/report.md',
    ]);
  });

  it('блокирует кириллицу, разный регистр Windows, обратные слэши и .tmp-audit, разрешая README.md', () => {
    const files = [
      'docs/product/interviews/README.md',
      'docs/product/interviews/readme.md',
      'docs/product/interviews/Интервью с ГИП.md',
      'Docs/Product/Interviews/secret.md',
      'docs\\product\\interviews\\nested\\note.md',
      '.tmp-audit/2026-12-19/tracks/wave-01.md',
      'docs/product/vision.md',
      'scripts/guard-local-only.mjs',
    ];
    assert.deepEqual(findLocalOnlyOffenders(files), [
      'docs/product/interviews/Интервью с ГИП.md',
      'Docs/Product/Interviews/secret.md',
      'docs\\product\\interviews\\nested\\note.md',
      '.tmp-audit/2026-12-19/tracks/wave-01.md',
    ]);
  });
});

describe('infra/nginx/web.conf — закрытие внутренних маршрутов ONLYOFFICE (W17-16)', () => {
  it('не пропускает S2S/служебные маршруты ONLYOFFICE ни напрямую, ни через версионный префикс', () => {
    const conf = readFileSync(join(REPO_ROOT, 'infra/nginx/web.conf'), 'utf8');
    const match = conf.match(/location\s+~\s+(\^\/[^\s{]+)\s*\{[^}]*nodus_documentserver/s);
    assert.ok(match, 'Не найден location ~ для nodus_documentserver в infra/nginx/web.conf');
    const re = new RegExp(match[1]);

    // Разрешённые браузерные пути (с версионным префиксом и без).
    for (const allowed of [
      '/web-apps/apps/api/documents/api.js',
      '/9.4.0-a1b2c3/web-apps/apps/api/documents/api.js',
      '/sdkjs/word/sdk-all.js',
      '/9.4.0-a1b2c3/sdkjs/word/sdk-all.js',
      '/doc/key123/c/info',
      '/9.4.0-a1b2c3/cache/files/data/abc/output.bin',
      '/9.4.0-a1b2c3/fonts/arial.ttf',
    ]) {
      assert.ok(re.test(allowed), `Браузерный путь ONLYOFFICE должен проксироваться: ${allowed}`);
    }

    // Закрытые S2S и служебные пути — в т.ч. с версионным префиксом (регрессия обхода через |).
    for (const blocked of [
      '/converter',
      '/9.4.0-a1b2c3/converter',
      '/0.0.0-0/ConvertService.ashx',
      '/coauthoring/CommandService.ashx',
      '/9.4.0-a1b2c3/coauthoring/CommandService.ashx',
      '/docbuilder',
      '/9.4.0-a1b2c3/docbuilder',
      '/healthcheck',
      '/0.0.0-0/healthcheck',
      '/welcome/',
      '/9.4.0-a1b2c3/ai-proxy/v1/chat',
    ]) {
      assert.equal(
        re.test(blocked),
        false,
        `Служебный/S2S путь ONLYOFFICE НЕ должен проксироваться наружу: ${blocked}`,
      );
    }
  });
});
