import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { collectCoverage } from './lib/diff-coverage.mjs';
import {
  buildReverseImportGraph,
  collectPackageFiles,
  extractLocalSpecifiers,
  findAffectedTests,
  resolveRelativeImport,
} from './lib/import-graph.mjs';
import {
  COVERAGE_PACKAGES,
  buildVitestScopedArgs,
  selectApiGuardTests,
  selectPackageGuardTests,
} from './scoped-coverage.mjs';

/**
 * Юнит-тесты быстрого обратного графа импортов (`scripts/lib/import-graph.mjs`)
 * и хелперов `scripts/scoped-coverage.mjs` (#1884).
 */

describe('import-graph.mjs — извлечение и разрешение локальных импортов', () => {
  it('извлекает однострочные, многострочные, side-effect и vi.mock спецификаторы, игнорируя внешние и lazy', () => {
    const src = [
      "import React from 'react';",
      "import {\n  EdgeHints,\n  BoardScroller,\n} from './board-scroller.js';",
      "export * from '../lib/edge-scroll.js';",
      "import './styles.css';",
      "vi.mock<typeof import('./hook.js')>('./hook.js', () => ({}));",
      "const LazyPage = () => import('./lazy-page.tsx');",
    ].join('\n');

    const staticSpecs = extractLocalSpecifiers(src);
    assert.deepEqual(staticSpecs.sort(), [
      '../lib/edge-scroll.js',
      './board-scroller.js',
      './hook.js',
      './styles.css',
    ]);

    const withDynamic = extractLocalSpecifiers(src, { includeDynamic: true });
    assert.ok(withDynamic.includes('./lazy-page.tsx'));
  });

  it('разрешает ESM .js импорты в реальные .ts/.tsx и индексные файлы', () => {
    const fileSet = new Set([
      'src/shared/ui/board/board-scroller.tsx',
      'src/shared/lib/utils/index.ts',
      'src/features/tasks/task-list.tsx',
    ]);
    assert.equal(
      resolveRelativeImport(
        'src/features/tasks/task-list.tsx',
        '../../shared/ui/board/board-scroller.js',
        fileSet,
      ),
      'src/shared/ui/board/board-scroller.tsx',
    );
    assert.equal(
      resolveRelativeImport('src/features/tasks/task-list.tsx', '../../shared/lib/utils', fileSet),
      'src/shared/lib/utils/index.ts',
    );
    assert.equal(
      resolveRelativeImport('src/features/tasks/task-list.tsx', '@nodus/contracts', fileSet),
      null,
    );
    // Импорты каталога с хвостовым слэшем (`./`, `../`, `./utils/`) не дают двойной слэш.
    assert.equal(
      resolveRelativeImport('src/shared/lib/utils/helper.ts', './', fileSet),
      'src/shared/lib/utils/index.ts',
    );
    assert.equal(
      resolveRelativeImport('src/shared/lib/utils/sub/child.ts', '../', fileSet),
      'src/shared/lib/utils/index.ts',
    );
    assert.equal(
      resolveRelativeImport('src/shared/lib/foo.ts', './utils/', fileSet),
      'src/shared/lib/utils/index.ts',
    );
  });

  it('для тестовых файлов включает динамический await import(), а для обычных модулей — нет', () => {
    const files = {
      'src/editor.tsx': 'export const Editor = 1;',
      'src/editor.test.tsx': "const mod = await import('./editor.js');",
      'src/router.tsx': "export const load = () => import('./editor.js');",
      'src/router.test.tsx': "import { load } from './router.js';",
    };
    const reverse = buildReverseImportGraph(Object.keys(files), (f) => files[f]);
    const result = findAffectedTests(['src/editor.tsx'], reverse);
    assert.deepEqual(result.tests, ['src/editor.test.tsx']);
  });

  it('находит затронутые тесты вверх по графу, всегда сохраняет глубины 0..1 и ограничивает глубокие транзитивные', () => {
    const files = {
      'src/core.ts': 'export const core = 1;',
      'src/core.test.ts': "import { core } from './core.js';",
      'src/mid.ts': "import { core } from './core.js'; export const mid = core;",
      'src/mid-a.test.ts': "import { mid } from './mid.js';",
      'src/mid-b.test.ts': "import { mid } from './mid.js';",
      'src/mid-c.test.ts': "import { mid } from './mid.js';",
      'src/unrelated.test.ts': 'export const ok = true;',
    };
    const reverse = buildReverseImportGraph(Object.keys(files), (f) => files[f]);

    const full = findAffectedTests(['src/core.ts'], reverse, { maxTests: 10 });
    assert.deepEqual(full.tests, [
      'src/core.test.ts',
      'src/mid-a.test.ts',
      'src/mid-b.test.ts',
      'src/mid-c.test.ts',
    ]);
    assert.equal(full.truncated, false);

    // Потолок maxTests=2: глубина 1 (core.test.ts) сохранена всегда + 1 тест с глубины 2, остальные усечены.
    const capped = findAffectedTests(['src/core.ts'], reverse, { maxTests: 2 });
    assert.equal(capped.tests.length, 2);
    assert.ok(capped.tests.includes('src/core.test.ts'));
    assert.equal(capped.truncated, true);
    assert.equal(capped.totalReachable, 4);

    // Повторное попадание уже выбранного extraTests на глубине ≥ 2 не выставляет ложный truncated.
    const noFalseTrunc = findAffectedTests(['src/core.ts'], reverse, {
      maxTests: 4,
      extraTests: ['src/mid-a.test.ts'],
    });
    assert.equal(noFalseTrunc.truncated, false);
    assert.equal(noFalseTrunc.tests.length, 4);
  });
});

describe('scoped-coverage.mjs — сборка аргументов и охранные тесты API', () => {
  let tmpPkg;

  before(() => {
    tmpPkg = fs.mkdtempSync(path.join(os.tmpdir(), 'nodus-scoped-cov-'));
    fs.mkdirSync(path.join(tmpPkg, 'src/modules/tasks'), { recursive: true });
    fs.writeFileSync(path.join(tmpPkg, 'src/rbac-inventory.test.ts'), 'export {};\n');
    fs.writeFileSync(path.join(tmpPkg, 'src/feature-flag-inventory.test.ts'), 'export {};\n');
    fs.writeFileSync(path.join(tmpPkg, 'src/modules/tasks/tasks.controller.ts'), 'export {};\n');
    fs.writeFileSync(path.join(tmpPkg, 'vite-plugin.ts'), 'export {};\n');
  });

  after(() => {
    fs.rmSync(tmpPkg, { recursive: true, force: true });
  });

  it('collectPackageFiles собирает src и extraFiles, игнорируя d.ts', () => {
    fs.writeFileSync(path.join(tmpPkg, 'src/types.d.ts'), 'export type X = 1;\n');
    const found = collectPackageFiles(tmpPkg, {
      roots: ['src'],
      extraFiles: ['vite-plugin.ts', 'missing.ts'],
    });
    assert.ok(found.includes('src/modules/tasks/tasks.controller.ts'));
    assert.ok(found.includes('vite-plugin.ts'));
    assert.equal(found.includes('src/types.d.ts'), false);
  });

  it('selectPackageGuardTests добавляет rbac/feature-flag в api и releases.test.ts для whats-new JSON в web', () => {
    assert.deepEqual(selectApiGuardTests(['src/modules/tasks/tasks.controller.ts'], tmpPkg), [
      'src/rbac-inventory.test.ts',
    ]);
    assert.deepEqual(selectApiGuardTests(['src/modules/tasks/tasks.module.ts'], tmpPkg), [
      'src/feature-flag-inventory.test.ts',
    ]);
    assert.deepEqual(selectApiGuardTests(['src/modules/tasks/tasks.helper.ts'], tmpPkg), []);

    fs.mkdirSync(path.join(tmpPkg, 'src/features/whats-new/model'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpPkg, 'src/features/whats-new/model/releases.test.ts'),
      'export {};\n',
    );
    assert.deepEqual(
      selectPackageGuardTests(
        '@nodus/web',
        ['src/features/whats-new/releases/0.38.0.json'],
        tmpPkg,
      ),
      ['src/features/whats-new/model/releases.test.ts'],
    );
    // Корневые тесты vite-плагинов присутствуют в extraFiles @nodus/web.
    assert.ok(COVERAGE_PACKAGES['@nodus/web'].extraFiles.includes('vite-pdfjs-wasm.test.ts'));
    assert.ok(COVERAGE_PACKAGES['@nodus/web'].extraFiles.includes('vite-portal-version.test.ts'));
  });

  it('buildVitestScopedArgs включает coverage с обнулением глобальных порогов только при наличии source-файлов', () => {
    const withCov = buildVitestScopedArgs(['src/a.test.ts'], ['src/a.ts', 'src/b.ts']);
    assert.ok(withCov.includes('--coverage'));
    assert.ok(withCov.includes('--coverage.thresholds.lines=0'));
    assert.ok(withCov.includes('--coverage.include=src/a.ts'));
    assert.ok(withCov.includes('--coverage.include=src/b.ts'));

    const testOnly = buildVitestScopedArgs(['src/a.test.ts'], []);
    assert.deepEqual(testOnly, ['run', 'src/a.test.ts']);
  });

  it('collectCoverage с includeIntegration: false игнорирует устаревший coverage-integration/lcov.info', () => {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nodus-cov-unit-only-'));
    try {
      fs.mkdirSync(path.join(fakeRoot, 'apps/api/coverage'), { recursive: true });
      fs.mkdirSync(path.join(fakeRoot, 'apps/api/coverage-integration'), { recursive: true });
      fs.writeFileSync(path.join(fakeRoot, 'apps/api/coverage/lcov.info'), '', 'utf8');
      fs.writeFileSync(
        path.join(fakeRoot, 'apps/api/coverage-integration/lcov.info'),
        'SF:src/a.ts\nDA:1,5\nend_of_record\n',
        'utf8',
      );
      const both = collectCoverage(fakeRoot, { includeIntegration: true });
      assert.equal(both.coverage.get('apps/api/src/a.ts')?.get(1), 5);

      const unitOnly = collectCoverage(fakeRoot, { includeIntegration: false });
      assert.equal(unitOnly.coverage.has('apps/api/src/a.ts'), false);
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });
});
