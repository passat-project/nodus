import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  chunkItems,
  computeAffectedPackages,
  mergeChangedFiles,
  ownerPackage,
  parseChangedArgs,
  pickLintTargets,
  pickPrettierTargets,
  planChangedTests,
} from './changed-checks.mjs';

const PACKAGES = [
  { name: '@nodus/contracts', dir: 'packages/contracts', deps: [], vitest: true },
  { name: '@nodus/ui', dir: 'packages/ui', deps: [], vitest: false },
  {
    name: '@nodus/web',
    dir: 'apps/web',
    deps: ['@nodus/contracts', '@nodus/ui'],
    vitest: true,
  },
  { name: '@nodus/api', dir: 'apps/api', deps: ['@nodus/contracts'], vitest: true },
];

describe('parseChangedArgs (#1401)', () => {
  it('подкоманда без флагов — база origin/main', () => {
    assert.deepEqual(parseChangedArgs(['format']), { command: 'format', base: 'origin/main' });
  });

  it('--base переопределяет базу сравнения', () => {
    assert.deepEqual(parseChangedArgs(['lint', '--base', 'main']), {
      command: 'lint',
      base: 'main',
    });
    assert.deepEqual(parseChangedArgs(['test', '--base', 'HEAD~3']), {
      command: 'test',
      base: 'HEAD~3',
    });
  });

  it('неизвестная команда (или пустая) — ошибка', () => {
    assert.throws(() => parseChangedArgs(['nope']), /Неизвестная команда/);
    assert.throws(() => parseChangedArgs([]), /Неизвестная команда/);
  });

  it('--base без значения — ошибка, а не молчаливый откат на origin/main', () => {
    assert.throws(() => parseChangedArgs(['format', '--base']), /--base требует значение/);
    assert.throws(() => parseChangedArgs(['lint', '--base', '']), /--base требует значение/);
  });
});

describe('chunkItems (#1401)', () => {
  it('режет список на батчи не больше size', () => {
    assert.deepEqual(chunkItems([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunkItems([1, 2, 3, 4], 2), [
      [1, 2],
      [3, 4],
    ]);
    assert.deepEqual(chunkItems([], 10), []);
  });

  it('некорректный размер батча — ошибка', () => {
    assert.throws(() => chunkItems([1], 0), /положительным/);
    assert.throws(() => chunkItems([1], -1), /положительным/);
    assert.throws(() => chunkItems([1], 1.5), /положительным/);
  });
});

describe('mergeChangedFiles (#1401)', () => {
  it('объединяет списки без дублей и сортирует', () => {
    assert.deepEqual(mergeChangedFiles(['b.ts', 'a.ts', ''], ['c.ts', 'a.ts'], ['d.ts']), [
      'a.ts',
      'b.ts',
      'c.ts',
      'd.ts',
    ]);
  });

  it('пустые списки — пустой результат', () => {
    assert.deepEqual(mergeChangedFiles([], ['']), []);
  });
});

describe('pickPrettierTargets / pickLintTargets (#1401)', () => {
  const exists = (f) => new Set(['a.ts', 'b.md', 'd.ts', 'c.mjs', 'e.json']).has(f);

  it('Prettier — только подходящие расширения и существующие файлы', () => {
    assert.deepEqual(
      pickPrettierTargets(['a.ts', 'b.md', 'gone.ts', 'pic.png', 'e.json'], exists),
      ['a.ts', 'b.md', 'e.json'],
    );
  });

  it('ESLint — только JS/TS-расширения и существующие файлы', () => {
    assert.deepEqual(pickLintTargets(['a.ts', 'b.md', 'gone.ts', 'c.mjs', 'e.json'], exists), [
      'a.ts',
      'c.mjs',
    ]);
  });
});

describe('ownerPackage / computeAffectedPackages (#1401)', () => {
  it('владелец — пакет с префиксом каталога (граница каталога, не подстрока)', () => {
    assert.equal(ownerPackage('apps/web/src/x.tsx', PACKAGES)?.name, '@nodus/web');
    assert.equal(ownerPackage('apps/web/x.tsx', PACKAGES)?.name, '@nodus/web');
    assert.equal(ownerPackage('apps/web-e2e/x.ts', PACKAGES), null);
    assert.equal(ownerPackage('docs/guide.md', PACKAGES), null);
  });

  it('прямое изменение пакета — только он сам', () => {
    const { direct, affected } = computeAffectedPackages(['apps/web/src/x.tsx'], PACKAGES);
    assert.deepEqual([...direct], ['@nodus/web']);
    assert.deepEqual([...affected], ['@nodus/web']);
  });

  it('изменение библиотеки тянет транзитивных потребителей', () => {
    const { direct, affected } = computeAffectedPackages(['packages/contracts/src/a.ts'], PACKAGES);
    assert.deepEqual([...direct], ['@nodus/contracts']);
    assert.deepEqual([...affected].sort(), ['@nodus/api', '@nodus/contracts', '@nodus/web']);
  });

  it('транзитивность: цепочка A → B → C (потребитель потребителя тоже затронут)', () => {
    const chain = [
      { name: '@nodus/deep', dir: 'packages/deep', deps: [], vitest: true },
      { name: '@nodus/mid', dir: 'packages/mid', deps: ['@nodus/deep'], vitest: false },
      { name: '@nodus/web', dir: 'apps/web', deps: ['@nodus/mid'], vitest: true },
    ];
    const { direct, affected } = computeAffectedPackages(['packages/deep/src/a.ts'], chain);
    assert.deepEqual([...direct], ['@nodus/deep']);
    assert.deepEqual([...affected].sort(), ['@nodus/deep', '@nodus/mid', '@nodus/web']);
  });

  it('изменение пакета без своих тестов (ui) задевает потребителя', () => {
    const { direct, affected } = computeAffectedPackages(['packages/ui/src/a.ts'], PACKAGES);
    assert.deepEqual([...direct], ['@nodus/ui']);
    assert.deepEqual([...affected].sort(), ['@nodus/ui', '@nodus/web']);
  });

  it('файлы вне пакетов (docs, scripts) пакетов не задевают', () => {
    const { direct, affected } = computeAffectedPackages(['docs/process/workflow.md'], PACKAGES);
    assert.equal(direct.size, 0);
    assert.equal(affected.size, 0);
  });
});

describe('planChangedTests (#1401)', () => {
  it('свои изменения → vitest --changed в пакете', () => {
    assert.deepEqual(planChangedTests(['apps/web/src/a.tsx'], PACKAGES), [
      { name: '@nodus/web', dir: 'apps/web', mode: 'changed' },
    ]);
  });

  it('зависимость изменилась → полный прогон у потребителей, --changed у владельца', () => {
    assert.deepEqual(planChangedTests(['packages/contracts/src/a.ts'], PACKAGES), [
      { name: '@nodus/api', dir: 'apps/api', mode: 'full' },
      { name: '@nodus/contracts', dir: 'packages/contracts', mode: 'changed' },
      { name: '@nodus/web', dir: 'apps/web', mode: 'full' },
    ]);
  });

  it('пакет без vitest (ui) не запускается сам, но его потребитель — да', () => {
    assert.deepEqual(planChangedTests(['packages/ui/src/button.tsx'], PACKAGES), [
      { name: '@nodus/web', dir: 'apps/web', mode: 'full' },
    ]);
  });

  it('только docs/scripts → тестов нет', () => {
    assert.deepEqual(planChangedTests(['docs/process/workflow.md', 'scripts/x.mjs'], PACKAGES), []);
  });
});
