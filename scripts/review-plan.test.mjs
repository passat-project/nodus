import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewPlan, formatReviewPlanText, parseNumstat } from './review-plan.mjs';

/**
 * Юнит-тесты детерминированного диспетчера `scripts/review-plan.mjs`.
 * Проверяют разбор `git diff --numstat`, классификацию риска и точность
 * назначения всех 6 профильных субагентов-валидаторов без ложных срабатываний.
 */

test('parseNumstat разбирает текстовые и бинарные строки diff', () => {
  const raw = [
    '12\t4\tapps/api/src/modules/tasks/tasks.service.ts',
    '-\t-\tdocs/pr-assets/1478/light.png',
    '3\t0\tREADME.md',
  ].join('\n');

  const parsed = parseNumstat(raw);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    path: 'apps/api/src/modules/tasks/tasks.service.ts',
    additions: 12,
    deletions: 4,
    isBinary: false,
  });
  assert.deepEqual(parsed[1], {
    path: 'docs/pr-assets/1478/light.png',
    additions: 0,
    deletions: 0,
    isBinary: true,
  });
});

test('обычные docs без канона процесса не требуют субагентов', () => {
  const plan = buildReviewPlan([
    { path: 'docs/guide/tasks.md', additions: 20, deletions: 2, isBinary: false },
    { path: 'docs/product/incubator/i-100-idea.md', additions: 15, deletions: 0, isBinary: false },
  ]);

  assert.equal(plan.summary.riskTier, 'docs-only');
  assert.deepEqual(plan.reviewers, []);
});

test('правка канона процесса и корневого package.json не раздувает риск и вызывает только code-reviewer', () => {
  const plan = buildReviewPlan([
    { path: 'docs/process/workflow.md', additions: 400, deletions: 100, isBinary: false },
    { path: 'AGENTS.md', additions: 300, deletions: 50, isBinary: false },
    { path: 'package.json', additions: 1, deletions: 0, isBinary: false },
  ]);

  assert.equal(plan.summary.productFileCount, 1);
  assert.equal(plan.summary.riskTier, 'trivial');
  assert.deepEqual(
    plan.reviewers.map((r) => r.name),
    ['code-reviewer'],
  );
});

test('чистые unit-тесты не вызывают security/db/perf/frontend специалистов', () => {
  const plan = buildReviewPlan([
    {
      path: 'apps/api/src/modules/tasks/tasks.service.test.ts',
      additions: 80,
      deletions: 5,
      isBinary: false,
    },
    {
      path: 'apps/web/src/features/tasks/task-card.test.tsx',
      additions: 40,
      deletions: 2,
      isBinary: false,
    },
  ]);

  assert.deepEqual(
    plan.reviewers.map((r) => r.name),
    ['code-reviewer'],
  );
  assert.equal(plan.reminders.uiSnapshotsRequired, false);
});

test('охранный тест rbac-inventory.test.ts считается поверхностью доступа', () => {
  const plan = buildReviewPlan([
    { path: 'apps/api/src/rbac-inventory.test.ts', additions: 15, deletions: 3, isBinary: false },
  ]);

  const names = plan.reviewers.map((r) => r.name);
  assert.ok(names.includes('code-reviewer'));
  assert.ok(names.includes('security-access-reviewer'));
});

test('крупная fullstack-фича (миграция + API + WS + ECharts UI) включает все 6 специалистов и MEGA-флаг', () => {
  const entries = [
    {
      path: 'apps/api/prisma/migrations/20261213_reports/migration.sql',
      additions: 120,
      deletions: 0,
      isBinary: false,
    },
    {
      path: 'apps/api/src/modules/reports/reports.controller.ts',
      additions: 260,
      deletions: 10,
      isBinary: false,
    },
    {
      path: 'apps/api/src/modules/reports/reports.service.ts',
      additions: 500,
      deletions: 20,
      isBinary: false,
    },
    { path: 'apps/gateway/src/rooms.ts', additions: 40, deletions: 5, isBinary: false },
    {
      path: 'apps/web/src/features/reports/echarts-widget.tsx',
      additions: 450,
      deletions: 0,
      isBinary: false,
    },
    {
      path: 'packages/contracts/src/reports/reports.schema.ts',
      additions: 700,
      deletions: 0,
      isBinary: false,
    },
  ];

  const plan = buildReviewPlan(entries);
  assert.equal(plan.summary.riskTier, 'mega');
  assert.equal(plan.summary.recommendIntermediateGate, true);
  assert.deepEqual(
    plan.reviewers.map((r) => r.name),
    [
      'code-reviewer',
      'security-access-reviewer',
      'security-appsec-reviewer',
      'data-db-reviewer',
      'perf-reliability-reviewer',
      'frontend-state-reviewer',
    ],
  );
  assert.equal(plan.reminders.uiSnapshotsRequired, true);
  assert.equal(plan.reminders.guideCheckRequired, true);
  assert.equal(plan.reminders.touchedModules.length, 2);
});

test('небольшая правка логики UI включает code-reviewer и frontend-state-reviewer без бэкенд-специалистов', () => {
  const plan = buildReviewPlan([
    {
      path: 'apps/web/src/features/tasks/task-toolbar.tsx',
      additions: 18,
      deletions: 6,
      isBinary: false,
    },
    { path: 'docs/guide/tasks.md', additions: 4, deletions: 1, isBinary: false },
  ]);

  assert.equal(plan.summary.riskTier, 'trivial');
  assert.deepEqual(
    plan.reviewers.map((r) => r.name),
    ['code-reviewer', 'frontend-state-reviewer'],
  );
  assert.equal(plan.reminders.guideCheckRequired, false);
});

test('изменение pnpm-lock.yaml включает security-appsec-reviewer и напоминание про pnpm audit', () => {
  const plan = buildReviewPlan([
    { path: 'pnpm-lock.yaml', additions: 200, deletions: 150, isBinary: false },
  ]);

  const names = plan.reviewers.map((r) => r.name);
  assert.ok(names.includes('security-appsec-reviewer'));
  assert.equal(plan.reminders.lockfileTouched, true);

  const text = formatReviewPlanText(plan, { rangeLabel: 'main...HEAD' });
  assert.match(text, /pnpm audit --prod/);
  assert.match(text, /send_message в старую сессию запрещён/);
});

test('parseNumstat разворачивает синтаксис переименования git и снимает кавычки', () => {
  const raw = [
    '5\t2\tdocs/old.md => apps/api/src/modules/tasks/tasks.service.ts',
    '3\t1\tapps/api/src/modules/{old => new}/tasks.service.ts',
    '1\t0\t"apps/web/src/styles/theme.css"',
  ].join('\n');

  const parsed = parseNumstat(raw);
  assert.equal(parsed[0].path, 'apps/api/src/modules/tasks/tasks.service.ts');
  assert.equal(parsed[1].path, 'apps/api/src/modules/new/tasks.service.ts');
  assert.equal(parsed[2].path, 'apps/web/src/styles/theme.css');

  const plan = buildReviewPlan(parsed);
  assert.ok(plan.reviewers.some((r) => r.name === 'security-access-reviewer'));
  assert.ok(plan.reviewers.some((r) => r.name === 'data-db-reviewer'));
  assert.equal(
    plan.reminders.touchedModules.some((m) => m.dir.includes('{')),
    false,
  );
});

test('критичные пути репозитория (Dockerfile, raw SQL, CSV, middleware, interceptors, queue/job, tools) назначают профильных валидаторов', () => {
  const dockerfilePlan = buildReviewPlan([
    { path: 'apps/api/Dockerfile', additions: 4, deletions: 1, isBinary: false },
  ]);
  assert.ok(dockerfilePlan.reviewers.some((r) => r.name === 'security-appsec-reviewer'));

  const sqlPlan = buildReviewPlan([
    {
      path: 'apps/api/src/modules/search/search-query.sql.ts',
      additions: 10,
      deletions: 2,
      isBinary: false,
    },
    { path: 'apps/api/src/core/lists/list-csv.ts', additions: 6, deletions: 1, isBinary: false },
  ]);
  const sqlNames = sqlPlan.reviewers.map((r) => r.name);
  assert.ok(sqlNames.includes('security-access-reviewer'));
  assert.ok(sqlNames.includes('security-appsec-reviewer'));
  assert.ok(sqlNames.includes('data-db-reviewer'));

  const sqlContextOnly = buildReviewPlan([
    {
      path: 'apps/api/src/modules/correspondence/letters/letter-list-sql-context.ts',
      additions: 8,
      deletions: 1,
      isBinary: false,
    },
  ]);
  assert.ok(sqlContextOnly.reviewers.some((r) => r.name === 'security-access-reviewer'));

  const corePlan = buildReviewPlan([
    {
      path: 'apps/api/src/core/openapi/docs-auth.middleware.ts',
      additions: 5,
      deletions: 1,
      isBinary: false,
    },
    {
      path: 'apps/api/src/core/interceptors/idempotency.interceptor.ts',
      additions: 5,
      deletions: 1,
      isBinary: false,
    },
    {
      path: 'apps/api/src/modules/files/files-cleanup.queue.ts',
      additions: 5,
      deletions: 1,
      isBinary: false,
    },
    {
      path: 'apps/api/src/modules/assistant/tools/definitions/tasks.tools.ts',
      additions: 5,
      deletions: 1,
      isBinary: false,
    },
  ]);
  const coreNames = corePlan.reviewers.map((r) => r.name);
  assert.ok(coreNames.includes('security-access-reviewer'));
  assert.ok(coreNames.includes('security-appsec-reviewer'));
  assert.ok(coreNames.includes('data-db-reviewer'));
  assert.ok(coreNames.includes('perf-reliability-reviewer'));
});

test('правки .zcode/skills|commands требуют code-reviewer, а CSS-правки веба включают uiSnapshotsRequired без frontend-state-reviewer', () => {
  const zcodePlan = buildReviewPlan([
    { path: '.zcode/commands/merge-approved-prs.md', additions: 8, deletions: 2, isBinary: false },
  ]);
  assert.deepEqual(
    zcodePlan.reviewers.map((r) => r.name),
    ['code-reviewer'],
  );

  const cssPlan = buildReviewPlan([
    { path: 'apps/web/src/styles/tokens.css', additions: 10, deletions: 4, isBinary: false },
  ]);
  assert.equal(cssPlan.reminders.uiSnapshotsRequired, true);
  assert.equal(
    cssPlan.reviewers.some((r) => r.name === 'frontend-state-reviewer'),
    false,
  );
});
