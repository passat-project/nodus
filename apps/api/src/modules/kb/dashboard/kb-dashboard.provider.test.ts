import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { KbAccessService } from '../kb-access.service.js';
import { KbDashboardProvider } from './kb-dashboard.provider.js';

const SPACE_OPEN = '00000000-0000-4000-8000-000000000601';
const SPACE_CLOSED = '00000000-0000-4000-8000-000000000602';

const READER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'reader@nodus.local',
  displayName: 'Читатель',
  permissions: [],
};

const EDITOR: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'editor@nodus.local',
  displayName: 'Редактор БЗ',
  permissions: [],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок провайдера Базы знаний с разными правами на открытую и закрытую базы. */
function makeProvider(options?: { enabled?: boolean; rawRows?: unknown[]; txRows?: unknown[] }) {
  const rawQueries: { sql: string; values: unknown[] }[] = [];
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.txRows ?? [{ val: 4, currencies: 0 }]);
    }),
  };
  const prisma = {
    kbSpace: {
      findMany: vi.fn().mockResolvedValue([{ id: SPACE_OPEN }, { id: SPACE_CLOSED }]),
    },
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      rawQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.rawRows ?? [{ status: 'published', cnt: 5 }]);
    }),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const kbAccess = {
    resolveSpacesAccess: vi.fn().mockImplementation(async (_spaces: unknown[], actor: AuthUser) => {
      if (actor.id === EDITOR.id) {
        return new Map([
          [SPACE_OPEN, { canRead: true, canEdit: true }],
          [SPACE_CLOSED, { canRead: true, canEdit: true }],
        ]);
      }
      return new Map([
        [SPACE_OPEN, { canRead: true, canEdit: false }],
        [SPACE_CLOSED, { canRead: false, canEdit: false }],
      ]);
    }),
  } as unknown as KbAccessService;

  return {
    provider: new KbDashboardProvider(prisma, flags, kbAccess),
    rawQueries,
    txQueries,
  };
}

/** Юнит-тесты BI-провайдера модуля `kb` (#1466, I8). */
describe('KbDashboardProvider (#1466)', () => {
  it('возвращает module_disabled и пустые drillDown/schema при выключенном флаге kb', async () => {
    const { provider } = makeProvider({ enabled: false });
    const q: WidgetQueryBody = {
      kind: 'chart',
      source: 'kb',
      metric: 'kb_pages_by_status',
      period: 'all',
    };
    expect((await provider.execute(q, READER)).status).toBe('module_disabled');
    expect((await provider.executeBuilderQuery(q, READER)).status).toBe('module_disabled');
    expect(await provider.drillDown({ query: q, limit: 10 }, READER)).toEqual({
      title: 'Статьи БЗ',
      items: [],
      total: 0,
    });
    expect(await provider.describeSchema()).toEqual([]);
  });

  it('kb_pages_by_status для редактора включает закрытую базу и черновики, а для читателя — только открытую и опубликованное', async () => {
    const { provider, txQueries } = makeProvider({
      txRows: [
        { status: 'published', cnt: 4 },
        { status: 'draft', cnt: 2 },
      ],
    });
    const q: WidgetQueryBody = {
      kind: 'chart',
      source: 'kb',
      metric: 'kb_pages_by_status',
      period: 'all',
    };

    const edRes = await provider.execute(q, EDITOR);
    expect(edRes.status).toBe('ok');
    expect(edRes.data).toMatchObject({ kind: 'chart', total: 6 });
    expect(JSON.stringify(txQueries[0]?.values)).toContain(SPACE_CLOSED);
    // У редактора `editIds` используется для фильтра статуса и обхода проверки скрытых предков (#1709).
    expect(txQueries[0]?.sql.match(/kp\."space_id" = ANY/g)?.length).toBe(3);
    expect(txQueries[0]?.sql).toContain('WITH RECURSIVE anc');

    txQueries.length = 0;
    const rdRes = await provider.execute(q, READER);
    expect(rdRes.status).toBe('ok');
    expect(JSON.stringify(txQueries[0]?.values)).toContain(SPACE_OPEN);
    expect(JSON.stringify(txQueries[0]?.values)).not.toContain(SPACE_CLOSED);
    // У читателя без editIds только одно условие `kp."space_id" = ANY` (по readAll) и обязательная проверка предков.
    expect(txQueries[0]?.sql.match(/kp\."space_id" = ANY/g)?.length).toBe(1);
    expect(txQueries[0]?.sql).toContain('WITH RECURSIVE anc');
    expect(txQueries[0]?.values).toContain(READER.id);
  });

  it('поддерживает executeBuilderQuery, drillDown и describeSchema для kb_pages', async () => {
    const { provider, txQueries } = makeProvider({ txRows: [{ cnt: 1 }] });
    const query: WidgetQueryBody = {
      kind: 'kpi',
      source: 'kb',
      metric: 'kb_pages_by_status',
      period: 'all',
      builderQuery: {
        entity: 'kb_pages',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    await provider.execute(query, READER);
    expect(txQueries[0]?.sql).toContain('FROM');
    expect(txQueries[0]?.sql).toContain('"kb_pages" kp');
    expect(JSON.stringify(txQueries[0]?.values)).not.toContain(SPACE_CLOSED);

    txQueries.length = 0;
    await provider.drillDown({ query, limit: 15 }, EDITOR);
    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('COUNT(*) OVER()');
    expect(JSON.stringify(txQueries[0]?.values)).toContain(SPACE_CLOSED);

    const schema = await provider.describeSchema();
    expect(schema[0]?.entity).toBe('kb_pages');
    expect(schema[0]?.fields.map((f) => f.key)).toEqual([
      'title',
      'spaceId',
      'status',
      'authorId',
      'updatedAt',
    ]);
  });
});
