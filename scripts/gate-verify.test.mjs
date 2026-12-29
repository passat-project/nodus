import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GATE_STAMP_VERSION,
  buildGatePlan,
  formatStampMarkdown,
  isOnlyLegacyMaxLinesWarnings,
  parseLiveStackRunning,
  requiresFullCoverage,
  validateGateStamp,
} from './lib/gate-verify.mjs';

/**
 * Юнит-тесты быстрого локального гейта `scripts/lib/gate-verify.mjs`.
 * Проверяют точечный выбор шагов по затронутым слоям, парсинг live-stack
 * и строгую валидацию локального штампа прогона.
 */

test('web-only правка гоняет build/bundle:check ДО тяжёлого test:coverage и включает diff-coverage', () => {
  const plan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx']);
  const ids = plan.steps.map((s) => s.id);
  assert.deepEqual(ids, [
    'format:check',
    'lint',
    'typecheck',
    'build',
    'bundle:check',
    'test:coverage',
    'diff-coverage',
  ]);
  const typecheck = plan.steps.find((s) => s.id === 'typecheck');
  assert.ok(typecheck.args.includes('--continue'));
  assert.ok(typecheck.args.includes('--filter=@nodus/web'));
  assert.equal(typecheck.args.includes('--filter=@nodus/api'), false);
  const coverage = plan.steps.find((s) => s.id === 'test:coverage');
  assert.equal(coverage.cmd, 'node');
  assert.ok(coverage.args.includes('scripts/scoped-coverage.mjs'));
  assert.ok(coverage.args.includes('--filter=@nodus/web'));

  const fullPlan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx'], { full: true });
  const fullCoverage = fullPlan.steps.find((s) => s.id === 'test:coverage');
  assert.ok(fullCoverage.args.includes('--concurrency=1'));

  const fastPlan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx'], { fast: true });
  assert.deepEqual(
    fastPlan.steps.map((s) => s.id),
    ['format:check', 'lint', 'typecheck', 'build', 'bundle:check'],
  );
});

test('правка только unit-теста гоняет scoped-тесты без пустого diff-coverage', () => {
  const plan = buildGatePlan(['apps/web/src/features/tasks/task-card.test.tsx']);
  const ids = plan.steps.map((s) => s.id);
  assert.ok(ids.includes('test:coverage'));
  assert.equal(ids.includes('diff-coverage'), false);
});

test('правки глобальных конфигов, пакетных конфигов и базовых ядер общих библиотек эскалируют в полный turbo test:coverage (#1884)', () => {
  const cases = [
    'pnpm-lock.yaml',
    'tsconfig.base.json',
    'packages/contracts/src/index.ts',
    'packages/contracts/src/errors/error-codes.ts',
    'packages/contracts/src/pagination/cursor.ts',
    'packages/formula-engine/src/evaluate.ts',
    'packages/ui/src/components/button.tsx',
    'apps/web/vite.config.ts',
    'apps/api/vitest.config.ts',
    'apps/api/tsconfig.json',
    'apps/api/package.json',
  ];
  for (const file of cases) {
    assert.equal(requiresFullCoverage(file), true, `requiresFullCoverage для ${file}`);
    const plan = buildGatePlan([file]);
    const cov = plan.steps.find((s) => s.id === 'test:coverage');
    assert.ok(cov, `ожидался шаг test:coverage для ${file}`);
    assert.equal(cov.cmd, 'pnpm', `${file} должен эскалировать в полный turbo test:coverage`);
    assert.ok(cov.args.includes('test:coverage'), `${file}: turbo test:coverage`);
    assert.equal(cov.requiresSlot, true, `${file}: полный прогон должен занимать слот очереди`);
  }
  const diffCov = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx']).steps.find(
    (s) => s.id === 'diff-coverage',
  );
  assert.ok(diffCov.args.includes('--unit-only'));
});

test('доменные модули и переводы в packages/contracts не эскалируют в полный turbo test:coverage (#1986, #2017)', () => {
  const scopedContractFiles = [
    'packages/contracts/src/i18n/ru.ts',
    'packages/contracts/src/i18n/ru.test.ts',
    'packages/contracts/src/i18n/ru-tasks.ts',
    'packages/contracts/src/i18n/ru-absences.test.ts',
    'packages/contracts/src/notifications/notifications.schemas.ts',
    'packages/contracts/src/tasks/task.schema.ts',
  ];
  for (const file of scopedContractFiles) {
    assert.equal(requiresFullCoverage(file), false, file);
  }
  const mixedPlan = buildGatePlan([
    'packages/contracts/src/notifications/notifications.schemas.ts',
    'apps/web/src/features/notifications/components/notification-sound-popover.tsx',
  ]);
  const cov = mixedPlan.steps.find((s) => s.id === 'test:coverage');
  assert.equal(cov.cmd, 'node');
  assert.ok(cov.args.includes('scripts/scoped-coverage.mjs'));
  assert.ok(cov.args.includes('--filter=@nodus/contracts'));
  assert.ok(cov.args.includes('--filter=@nodus/web'));
  assert.equal(cov.requiresSlot, undefined);
});

test('isOnlyLegacyMaxLinesWarnings пропускает только легаси max-lines-warn из base без полного pnpm lint', () => {
  const legacyOnly = [
    {
      filePath: 'apps/web/src/shared/tasks/task-create-window.tsx',
      errorCount: 0,
      messages: [{ severity: 1, ruleId: 'nodus-internal/max-lines-warn' }],
    },
  ];
  assert.equal(
    isOnlyLegacyMaxLinesWarnings(legacyOnly, () => true),
    true,
  );
  assert.equal(
    isOnlyLegacyMaxLinesWarnings(legacyOnly, () => false),
    false,
  );
  assert.equal(
    isOnlyLegacyMaxLinesWarnings(
      [
        {
          filePath: 'a.ts',
          errorCount: 0,
          messages: [{ severity: 1, ruleId: 'no-console' }],
        },
      ],
      () => true,
    ),
    false,
  );
});

test('scripts-only + docs + корневой package.json не гоняют тяжёлые тесты и сборку приложений', () => {
  const plan = buildGatePlan([
    'scripts/review-plan.mjs',
    'docs/process/workflow.md',
    'package.json',
  ]);
  const ids = plan.steps.map((s) => s.id);
  assert.deepEqual(ids, ['format:check', 'lint', 'test:scripts']);
});

test('правка packages/contracts затрагивает всех потребителей (contracts, api, gateway, web)', () => {
  const plan = buildGatePlan(['packages/contracts/src/tasks/task.schema.ts']);
  const tc = plan.steps.find((s) => s.id === 'typecheck');
  assert.ok(tc.args.includes('--filter=@nodus/contracts'));
  assert.ok(tc.args.includes('--filter=@nodus/api'));
  assert.ok(tc.args.includes('--filter=@nodus/gateway'));
  assert.ok(tc.args.includes('--filter=@nodus/web'));
});

test('правка eslint.config.mjs включает полный lint, а docs/gotchas включает gotchas:check', () => {
  const plan = buildGatePlan(['eslint.config.mjs', 'docs/gotchas/backend.md']);
  const lint = plan.steps.find((s) => s.id === 'lint');
  assert.deepEqual(lint.args, ['lint']);
  assert.ok(plan.steps.some((s) => s.id === 'gotchas:check'));
});

test('parseLiveStackRunning различает живую песочницу (:3011/:4173) и dev-owner (:5173)', () => {
  const sandboxUpDevDown = [
    'mode     preview',
    'api      :3011  running (pid 51076)',
    'gateway  :3012  running (pid 6488)',
    'web      :4173  running (pid 48136)',
    'dev-owner :5173  down — приёмку отдавать на :4173',
  ].join('\n');
  assert.equal(parseLiveStackRunning(sandboxUpDevDown), true);

  const sandboxDownDevUp = [
    'api      :3011  stopped',
    'gateway  :3012  stopped',
    'web      :4173  stopped',
    'dev-owner :5173  running',
  ].join('\n');
  assert.equal(parseLiveStackRunning(sandboxDownDevUp), false);
});

test('validateGateStamp принимает валидный штамп и отклоняет чужой HEAD, другую базу, грязное дерево или пропущенный шаг', () => {
  const expectedPlan = buildGatePlan(['scripts/review-plan.mjs']);
  const validStamp = {
    version: GATE_STAMP_VERSION,
    commitSha: 'aaaa1111bbbb2222',
    treeSha: 'tttt111122223333',
    baseRef: 'main',
    mode: 'scoped',
    createdAt: '2026-12-13T00:00:00.000Z',
    allPassed: true,
    checks: expectedPlan.steps.map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pass',
      durationSec: 1.2,
      note: 'OK',
    })),
  };

  assert.equal(
    validateGateStamp(validStamp, {
      headSha: 'aaaa1111bbbb2222',
      treeSha: 'tttt111122223333',
      isClean: true,
      expectedPlan,
    }).valid,
    true,
  );

  assert.equal(
    validateGateStamp(validStamp, {
      headSha: 'aaaa1111bbbb2222',
      treeSha: 'tttt111122223333',
      isClean: false,
      expectedPlan,
    }).valid,
    false,
  );

  assert.equal(
    validateGateStamp(validStamp, {
      headSha: 'cccc3333dddd4444',
      treeSha: 'tttt111122223333',
      isClean: true,
      expectedPlan,
    }).valid,
    false,
  );

  assert.equal(
    validateGateStamp(
      { ...validStamp, baseRef: 'HEAD' },
      {
        headSha: 'aaaa1111bbbb2222',
        treeSha: 'tttt111122223333',
        isClean: true,
        expectedPlan,
      },
    ).valid,
    false,
  );

  assert.equal(
    validateGateStamp(
      { ...validStamp, checks: validStamp.checks.slice(0, 1) },
      {
        headSha: 'aaaa1111bbbb2222',
        treeSha: 'tttt111122223333',
        isClean: true,
        expectedPlan,
      },
    ).valid,
    false,
  );

  const md = formatStampMarkdown(validStamp);
  assert.match(md, /Штамп `pnpm gate:verify` валиден/);
  assert.match(md, /Не прогнано: ничего/);
});

test('packages/ui и tests/lint включают свои фильтры @nodus/ui и @nodus/tests-lint без дублей', () => {
  const uiPlan = buildGatePlan(['packages/ui/src/button.tsx']);
  const uiTc = uiPlan.steps.find((s) => s.id === 'typecheck');
  assert.ok(uiTc.args.includes('--filter=@nodus/ui'));
  assert.ok(uiTc.args.includes('--filter=@nodus/web'));

  const lintPkgPlan = buildGatePlan(['tests/lint/boundaries.test.ts']);
  const lintPkgTc = lintPkgPlan.steps.find((s) => s.id === 'typecheck');
  assert.ok(lintPkgTc.args.includes('--filter=@nodus/tests-lint'));
  assert.equal(lintPkgTc.args.filter((a) => a === '--filter=@nodus/ui').length, 1);
});

test('validateGateStamp отклоняет scoped-штамп при проверке --full и при расхождении охвата шага', () => {
  const scopedPlan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx']);
  const fullPlan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx'], { full: true });
  const widerPlan = buildGatePlan([
    'apps/web/src/features/tasks/task-card.tsx',
    'apps/api/src/modules/tasks/tasks.service.ts',
  ]);
  const scopedStamp = {
    version: GATE_STAMP_VERSION,
    commitSha: 'aaaa1111bbbb2222',
    treeSha: 'tttt111122223333',
    baseRef: 'main',
    mode: 'scoped',
    createdAt: '2026-12-13T00:00:00.000Z',
    allPassed: true,
    checks: scopedPlan.steps.map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pass',
      durationSec: 1.0,
      note: 'OK',
    })),
  };

  assert.equal(
    validateGateStamp(scopedStamp, {
      headSha: 'aaaa1111bbbb2222',
      treeSha: 'tttt111122223333',
      isClean: true,
      expectedPlan: fullPlan,
    }).valid,
    false,
  );

  assert.equal(
    validateGateStamp(scopedStamp, {
      headSha: 'aaaa1111bbbb2222',
      treeSha: 'tttt111122223333',
      isClean: true,
      expectedPlan: widerPlan,
    }).valid,
    false,
  );
});
