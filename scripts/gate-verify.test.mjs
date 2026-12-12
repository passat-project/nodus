import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GATE_STAMP_VERSION,
  buildGatePlan,
  formatStampMarkdown,
  parseLiveStackRunning,
  validateGateStamp,
} from './lib/gate-verify.mjs';

/**
 * Юнит-тесты быстрого локального гейта `scripts/lib/gate-verify.mjs`.
 * Проверяют точечный выбор шагов по затронутым слоям, парсинг live-stack
 * и строгую валидацию локального штампа прогона.
 */

test('web-only правка гоняет только @nodus/web (без @nodus/api и @nodus/gateway) и включает diff-coverage', () => {
  const plan = buildGatePlan(['apps/web/src/features/tasks/task-card.tsx']);
  const ids = plan.steps.map((s) => s.id);
  assert.deepEqual(ids, [
    'format:check',
    'lint',
    'typecheck',
    'test:coverage',
    'diff-coverage',
    'build',
  ]);
  const typecheck = plan.steps.find((s) => s.id === 'typecheck');
  assert.ok(typecheck.args.includes('--filter=@nodus/web'));
  assert.equal(typecheck.args.includes('--filter=@nodus/api'), false);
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
