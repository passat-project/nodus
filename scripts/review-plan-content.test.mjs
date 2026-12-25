import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewPlan, formatReviewPlanText, parseDiffContent } from './review-plan.mjs';

/**
 * Юнит-тесты контент-анализа диффа в `scripts/review-plan.mjs` (#1483):
 * проверяют отсутствие холостых запусков специалистов на нецелевых правках
 * и точный перехват скрытых рисков (`$executeRaw`, `ResizeObserver`, `docs/pr-assets/`).
 */

test('parseDiffContent собирает добавленные и удалённые строки по файлам без заголовков +++/---', () => {
  const patch = [
    'diff --git a/apps/api/src/modules/directory/departments.repository.ts b/apps/api/src/modules/directory/departments.repository.ts',
    '--- a/apps/api/src/modules/directory/departments.repository.ts',
    '+++ b/apps/api/src/modules/directory/departments.repository.ts',
    '@@ -10,0 +11,2 @@',
    '+await tx.$executeRaw(Prisma.sql`UPDATE departments SET sort_order = 0`);',
    '-// старый комментарий',
  ].join('\n');

  const content = parseDiffContent(patch);
  assert.deepEqual(content.get('apps/api/src/modules/directory/departments.repository.ts'), [
    'await tx.$executeRaw(Prisma.sql`UPDATE departments SET sort_order = 0`);',
    '// старый комментарий',
  ]);
});

test('контент-анализ убирает холостые запуски: UI на 250 строк → 2 роли; расчёт в service → 1 роль; CRUD без raw SQL → без AppSec и Perf', () => {
  const uiPlan = buildReviewPlan(
    [
      {
        path: 'apps/web/src/features/tasks/task-filter-bar.tsx',
        additions: 220,
        deletions: 30,
        isBinary: false,
      },
    ],
    new Map([
      [
        'apps/web/src/features/tasks/task-filter-bar.tsx',
        ['const [open, setOpen] = useState(false);'],
      ],
    ]),
  );
  assert.deepEqual(
    uiPlan.reviewers.map((r) => r.name),
    ['code-reviewer', 'frontend-state-reviewer'],
  );

  const calcPlan = buildReviewPlan(
    [
      {
        path: 'apps/api/src/modules/tasks/tasks.service.ts',
        additions: 25,
        deletions: 10,
        isBinary: false,
      },
    ],
    new Map([
      [
        'apps/api/src/modules/tasks/tasks.service.ts',
        ['const total = items.reduce((a, b) => a + b, 0);'],
      ],
    ]),
  );
  assert.deepEqual(
    calcPlan.reviewers.map((r) => r.name),
    ['code-reviewer'],
  );

  const crudPlan = buildReviewPlan(
    [
      {
        path: 'packages/contracts/src/tasks/task.schemas.ts',
        additions: 20,
        deletions: 2,
        isBinary: false,
      },
      { path: 'apps/api/prisma/models/tasks.prisma', additions: 4, deletions: 0, isBinary: false },
      {
        path: 'apps/api/src/modules/tasks/tasks.controller.ts',
        additions: 18,
        deletions: 0,
        isBinary: false,
      },
      {
        path: 'apps/web/src/features/tasks/task-form.tsx',
        additions: 190,
        deletions: 15,
        isBinary: false,
      },
    ],
    new Map([
      ['packages/contracts/src/tasks/task.schemas.ts', ['title: z.string().min(1)']],
      ['apps/api/prisma/models/tasks.prisma', ['subtitle String?']],
      [
        'apps/api/src/modules/tasks/tasks.controller.ts',
        ["@Patch('subtitle')", '@RequirePermissions(Permission.TASK_WRITE)'],
      ],
      ['apps/web/src/features/tasks/task-form.tsx', ['<input name="subtitle" />']],
    ]),
  );
  assert.deepEqual(
    crudPlan.reviewers.map((r) => r.name),
    ['code-reviewer', 'security-access-reviewer', 'data-db-reviewer', 'frontend-state-reviewer'],
  );
});

test('контент-анализ ловит скрытые риски в обычных файлах ($executeRaw, ResizeObserver, docs/pr-assets)', () => {
  const plan = buildReviewPlan(
    [
      {
        path: 'apps/api/src/modules/directory/departments.repository.ts',
        additions: 20,
        deletions: 0,
        isBinary: false,
      },
      {
        path: 'apps/web/src/features/directory/lib/use-structure-card-layout.ts',
        additions: 30,
        deletions: 0,
        isBinary: false,
      },
      { path: 'docs/pr-assets/1483/comb-light.png', additions: 0, deletions: 0, isBinary: true },
    ],
    new Map([
      [
        'apps/api/src/modules/directory/departments.repository.ts',
        ['await tx.$executeRaw(Prisma.sql`UPDATE departments SET sort_order = 1`);'],
      ],
      [
        'apps/web/src/features/directory/lib/use-structure-card-layout.ts',
        ['const observer = new ResizeObserver(() => measure());'],
      ],
    ]),
  );

  const names = plan.reviewers.map((r) => r.name);
  assert.ok(names.includes('security-appsec-reviewer'));
  assert.ok(names.includes('perf-reliability-reviewer'));
  assert.ok(names.includes('data-db-reviewer'));
  assert.equal(plan.reminders.prAssetsTouched, true);
  assert.match(formatReviewPlanText(plan, { rangeLabel: 'main...HEAD' }), /docs\/pr-assets\//);
});

test('калибровка #1884: обычный UI-фикс со скринами, rich-text/table без опасных маркеров не дёргает AppSec и Perf', () => {
  const plan = buildReviewPlan(
    [
      {
        path: 'apps/web/src/shared/chat/rich-chat-field.tsx',
        additions: 12,
        deletions: 4,
        isBinary: false,
      },
      {
        path: 'apps/web/src/shared/views/data-table.tsx',
        additions: 10,
        deletions: 2,
        isBinary: false,
      },
      { path: 'docs/pr-assets/1884/light.png', additions: 0, deletions: 0, isBinary: true },
    ],
    new Map([
      ['apps/web/src/shared/chat/rich-chat-field.tsx', ['className="px-2 py-1"']],
      ['apps/web/src/shared/views/data-table.tsx', ['const showBorder = hovered && room.right;']],
    ]),
  );

  assert.deepEqual(
    plan.reviewers.map((r) => r.name),
    ['code-reviewer', 'frontend-state-reviewer'],
  );
  assert.equal(plan.reminders.prAssetsTouched, true);
  assert.equal(plan.reminders.sharedPrimitiveTouched, true);
  assert.equal(plan.reminders.pointerEventsOverlayRisk, false);
});

test('стражи UI-регрессий (#1879, #1883) и веб-AppSec-маркеры ловятся по контенту диффа', () => {
  const plan = buildReviewPlan(
    [
      {
        path: 'apps/web/src/shared/ui/board/board-scroller.tsx',
        additions: 15,
        deletions: 3,
        isBinary: false,
      },
      {
        path: 'apps/web/src/app/shell/card-stack-host.tsx',
        additions: 4,
        deletions: 1,
        isBinary: false,
      },
      {
        path: 'apps/web/src/features/reports/custom-tooltip.tsx',
        additions: 6,
        deletions: 0,
        isBinary: false,
      },
    ],
    new Map([
      [
        'apps/web/src/shared/ui/board/board-scroller.tsx',
        ["'pointer-events-auto cursor-pointer hover:border-input'"],
      ],
      ['apps/web/src/app/shell/card-stack-host.tsx', ['<LazyTaskCard key={id} taskId={id} />']],
      [
        'apps/web/src/features/reports/custom-tooltip.tsx',
        ['dangerouslySetInnerHTML={{ __html: html }}'],
      ],
    ]),
  );

  assert.equal(plan.reminders.pointerEventsOverlayRisk, true);
  assert.equal(plan.reminders.remountKeyRisk, true);
  assert.ok(plan.reviewers.some((r) => r.name === 'security-appsec-reviewer'));

  const text = formatReviewPlanText(plan, { rangeLabel: 'main...HEAD' });
  assert.match(text, /#1883/);
  assert.match(text, /#1879/);
});

test('бюджет размера PR (> 20 прод-файлов или > 1 200 прод-строк) выставляет oversized и предупреждение', () => {
  const plan = buildReviewPlan([
    {
      path: 'apps/web/src/features/tasks/big-panel.tsx',
      additions: 900,
      deletions: 400,
      isBinary: false,
    },
  ]);

  assert.equal(plan.summary.riskTier, 'oversized');
  assert.equal(plan.summary.exceedsPrBudget, true);
  assert.match(formatReviewPlanText(plan, { rangeLabel: 'main...HEAD' }), /ПРЕВЫШЕН БЮДЖЕТ/);
});

test('AppSec-регрессии веба и packages/ui: chart-options, markdown, rich-text-view, rehypeRaw и iframe (#1884)', () => {
  const cases = [
    {
      path: 'apps/web/src/shared/dashboard/widgets/chart-options.ts',
      lines: ['return `<b>${params.name}</b>`;'],
    },
    {
      path: 'apps/web/src/shared/dashboard/widgets/markdown-widget.tsx',
      lines: ['rehypePlugins={[rehypeRaw]}'],
    },
    {
      path: 'apps/web/src/features/assistant/components/assistant-markdown.tsx',
      lines: ['urlTransform={(u) => u}'],
    },
    {
      path: 'apps/web/src/shared/rich-text/rich-text-view.tsx',
      lines: ['const SAFE_URL_RE = /^(?:https?|mailto|data):/i;'],
    },
    {
      path: 'packages/ui/src/components/embed-frame.tsx',
      lines: ['<iframe src={url} srcDoc={html} />'],
    },
  ];

  for (const item of cases) {
    const plan = buildReviewPlan(
      [{ path: item.path, additions: 4, deletions: 2, isBinary: false }],
      new Map([[item.path, item.lines]]),
    );
    assert.ok(
      plan.reviewers.some((r) => r.name === 'security-appsec-reviewer'),
      `Ожидался security-appsec-reviewer для ${item.path}`,
    );
  }
});
