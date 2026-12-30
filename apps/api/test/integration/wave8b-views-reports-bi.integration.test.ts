import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../src/core/lists/bi-query-executor.js';
import type { BiEntitySqlSpec } from '../../src/core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../src/core/ports/dashboard-period.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { setupChatFixture, type ChatTestFixture } from './chat-fixtures.js';

/**
 * Интеграционные тесты PR 8B на реальной PostgreSQL:
 * - `GET /reports` фильтрует видимость в SQL ДО `take` (500+ чужих личных отчётов не скрывают общие);
 * - BI-запросы по `ind.*` типа `date` и денежному `MoneyValue` не падают и контролируют валюты;
 * - `executeBiTable` и `executeBiDrilldown` корректно отдают `total > limit` через `COUNT(*) OVER()`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'Волна 8B: видимость отчётов в SQL и BI-движок (PostgreSQL)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob'>;
    let projectId: string;
    let nodeKindId: string;
    let createdNodeKind = false;
    let prevReportsEnabled = true;
    const createdReportIds: string[] = [];
    const createdNodeIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob']);
      const flags = fx.app.get(FeatureFlagService);
      prevReportsEnabled = await flags.isEnabled('reports');
      if (!prevReportsEnabled) await flags.setEnabled('reports', true);

      const projectType = await fx.prisma.projectType.findFirstOrThrow({ select: { id: true } });
      const existingKind = await fx.prisma.nodeKind.findFirst({ select: { id: true } });
      if (existingKind) {
        nodeKindId = existingKind.id;
      } else {
        const k = await fx.prisma.nodeKind.create({
          data: { name: `W8B Kind ${fx.runId}`, icon: 'folder', color: 'blue' },
        });
        nodeKindId = k.id;
        createdNodeKind = true;
      }

      const proj = await fx.prisma.project.create({
        data: {
          name: `W8B BI ${fx.runId}`,
          typeId: projectType.id,
          visibility: 'open',
          managerId: fx.users.alice.id,
          creatorId: fx.users.alice.id,
          workflowId: randomUUID(),
          stageId: randomUUID(),
        },
      });
      projectId = proj.id;
    }, 120_000);

    afterAll(async () => {
      if (createdReportIds.length > 0) {
        await fx.prisma.report.deleteMany({ where: { id: { in: createdReportIds } } });
      }
      if (createdNodeIds.length > 0) {
        await fx.prisma.projectNode.deleteMany({ where: { id: { in: createdNodeIds } } });
      }
      if (projectId) {
        await fx.prisma.project.deleteMany({ where: { id: projectId } });
      }
      if (createdNodeKind && nodeKindId) {
        await fx.prisma.nodeKind.deleteMany({ where: { id: nodeKindId } });
      }
      if (fx && !prevReportsEnabled) {
        await fx.app.get(FeatureFlagService).setEnabled('reports', false);
      }
      await fx?.cleanup();
    });

    it('GET /reports при 510 чужих личных отчётах возвращает доступный общий отчёт', async () => {
      const sharedId = randomUUID();
      createdReportIds.push(sharedId);
      await fx.prisma.report.create({
        data: {
          id: sharedId,
          section: 'shared',
          scopeKind: 'company',
          ownerId: fx.users.bob.id,
          title: `Общий отчёт W8B ${fx.runId}`,
          shares: { create: [{ subjectKind: 'all', subjectId: null, level: 'view' }] },
        },
      });

      const bulkIds: string[] = [];
      const bulkData = Array.from({ length: 510 }, (_, idx) => {
        const id = randomUUID();
        bulkIds.push(id);
        return {
          id,
          section: 'personal',
          scopeKind: 'company',
          ownerId: fx.users.bob.id,
          title: `Чужой личный ${fx.runId}-${idx}`,
        };
      });
      createdReportIds.push(...bulkIds);
      await fx.prisma.report.createMany({ data: bulkData });

      const res = await fx.api(fx.users.alice, 'GET', '/reports');
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { items: { id: string; title: string }[] };
      expect(body.items.some((r) => r.id === sharedId)).toBe(true);
      // Чужие личные отчёты без share не попадают в ответ.
      expect(body.items.some((r) => bulkIds.includes(r.id))).toBe(false);
    }, 60_000);

    it('BI-запросы по ind.* (date и money), MoneyValue-фильтру и COUNT(*) OVER() работают без 500 PG', async () => {
      const indDateId = randomUUID();
      const indMoneyId = randomUUID();
      const nodes = [
        {
          id: randomUUID(),
          name: `Папка 1 ${fx.runId}`,
          indicatorValues: {
            [indDateId]: { kind: 'date', v: '2026-12-01' },
            [indMoneyId]: { kind: 'number', v: { amount: 1000, currencyId: 'BYN' } },
          },
        },
        {
          id: randomUUID(),
          name: `Папка 2 ${fx.runId}`,
          indicatorValues: {
            [indDateId]: { kind: 'date', v: '2026-12-10T10:00:00.000Z' },
            [indMoneyId]: { kind: 'number', v: { amount: 2500, currencyId: 'USD' } },
          },
        },
        {
          id: randomUUID(),
          name: `Папка 3 мусор ${fx.runId}`,
          indicatorValues: {
            [indDateId]: { kind: 'date', v: 'не-дата-2026' },
            [indMoneyId]: { kind: 'number', v: { amount: 300, currencyId: 'BYN' } },
          },
        },
      ];
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i]!;
        createdNodeIds.push(n.id);
        await fx.prisma.projectNode.create({
          data: {
            id: n.id,
            projectId,
            kindId: nodeKindId,
            name: n.name,
            order: `a${i}`,
            indicatorValues: n.indicatorValues,
          },
        });
      }

      const spec: BiEntitySqlSpec = {
        entity: 'folders',
        label: 'Папки',
        fromSql: Prisma.sql`"project_nodes" n`,
        idExpr: Prisma.sql`n."id"`,
        titleExpr: Prisma.sql`n."name"`,
        dateExpr: Prisma.sql`n."created_at"`,
        drilldownEntityKind: 'project',
        columns: {
          name: {
            key: 'name',
            label: 'Название',
            type: 'text',
            expr: Prisma.sql`n."name"`,
            groupable: false,
            aggregatable: false,
          },
        },
        indicatorColumn: Prisma.sql`n."indicator_values"`,
        indicatorDefs: new Map([
          [indDateId, { id: indDateId, name: 'Дата', kind: 'date' }],
          [indMoneyId, { id: indMoneyId, name: 'Бюджет', kind: 'number' }],
        ]),
      };
      const rbac = [Prisma.sql`n."project_id" = ${projectId}::uuid`];

      // 1. Период `this_month` 1 декабря в 00:30 по Минску (2026-11-30T21:30Z) находит Папку 1 по `ind.*(date)`.
      const dec1Minsk = resolvePeriodBounds('this_month', new Date('2026-11-30T21:30:00.000Z'));
      const kpiDate = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'kpi',
          source: 'projects',
          metric: 'projects_active',
          period: 'this_month',
          builderQuery: {
            entity: 'folders',
            dateField: `ind.${indDateId}`,
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        dec1Minsk,
      );
      expect(kpiDate.status).toBe('ok');
      expect(kpiDate.data).toMatchObject({ kind: 'kpi', value: 1 });

      // 2. Суммирование денежного `ind.*` по разным валютам даёт предупреждение о смешении валют.
      const kpiMixed = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'kpi',
          source: 'projects',
          metric: 'projects_active',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'sum', field: `ind.${indMoneyId}` }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(kpiMixed.data).toMatchObject({
        kind: 'kpi',
        value: 3800,
        hint: 'Обнаружены разные валюты',
        warning: 'mixed_currencies',
      });

      // 2б. Chart, Leaderboard и Pivot по денежному полю с разными валютами также возвращают `warning: 'mixed_currencies'` (#2040).
      const chartMixed = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'chart',
          source: 'projects',
          metric: 'projects_active',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            groupBy: { field: 'name' },
            measures: [{ fn: 'sum', field: `ind.${indMoneyId}` }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(chartMixed.data).toMatchObject({ kind: 'chart', warning: 'mixed_currencies' });

      const leadMixed = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'leaderboard',
          source: 'projects',
          metric: 'projects_active',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            groupBy: { field: 'name' },
            measures: [{ fn: 'sum', field: `ind.${indMoneyId}` }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(leadMixed.data).toMatchObject({ kind: 'leaderboard', warning: 'mixed_currencies' });

      const pivotMixed = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'pivot',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            groupBy: { field: 'name' },
            measures: [{ fn: 'sum', field: `ind.${indMoneyId}` }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(pivotMixed.data).toMatchObject({ kind: 'pivot', warning: 'mixed_currencies' });

      // 3. Фильтр MoneyValue `{ amount: 500, currencyId: 'BYN' }` (`gte`) отбирает только Папку 1 (1000 BYN).
      const kpiByn = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'kpi',
          source: 'projects',
          metric: 'projects_active',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'sum', field: `ind.${indMoneyId}` }],
            where: [
              {
                kind: 'field',
                field: `ind.${indMoneyId}`,
                op: 'gte',
                value: { amount: 500, currencyId: 'BYN' },
              },
            ],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(kpiByn.data).toMatchObject({
        kind: 'kpi',
        value: 1000,
        unit: 'BYN',
        hint: undefined,
      });

      // 3б. Table выводит код валюты рядом с суммой (`1000 BYN`, `2500 USD`, #2040).
      const tableMoney = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'table',
          period: 'all',
          limit: 10,
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'count' }],
            columns: ['name', `ind.${indMoneyId}`],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        spec,
        rbac,
        null,
      );
      const moneyValues = (
        tableMoney.data as { rows: { cells: Record<string, string | null> }[] }
      ).rows.map((r) => r.cells[`ind.${indMoneyId}`]);
      expect(moneyValues).toEqual(expect.arrayContaining(['1000 BYN', '2500 USD']));

      // 4. `executeBiTable` и `executeBiDrilldown` возвращают `total = 3` при `limit = 1` за один SQL-запрос.
      const tableRes = await executeBiBuilderQuery(
        fx.prisma,
        {
          kind: 'table',
          period: 'all',
          limit: 1,
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'count' }],
            columns: ['name'],
            where: [],
            sortBy: 'value_desc',
            limit: 1,
          },
        },
        spec,
        rbac,
        null,
      );
      expect(tableRes.data).toMatchObject({ kind: 'table', total: 3 });
      expect((tableRes.data as { rows: unknown[] }).rows).toHaveLength(1);

      const drillRes = await executeBiDrilldown(
        fx.prisma,
        {
          query: {
            kind: 'table',
            period: 'all',
            limit: 1,
            builderQuery: {
              entity: 'folders',
              measures: [{ fn: 'count' }],
              columns: ['name'],
              where: [],
              sortBy: 'value_desc',
              limit: 1,
            },
          },
          limit: 1,
        },
        spec,
        rbac,
        null,
      );
      expect(drillRes.total).toBe(3);
      expect(drillRes.items).toHaveLength(1);
    });
  },
);
