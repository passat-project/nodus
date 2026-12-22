import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FilterGroup } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { buildProjectTreeWhereSql } from './project-filter-sql.js';

/** Тестовый пользователь для проверки фильтрации проектов по статусам. */
const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'u@example.com',
  displayName: 'Тест Пользователь',
  permissions: [],
  departmentId: null,
};

/** Синтетические идентификаторы стадий и представления для регрессионных тестов (#1763). */
const STAGE_SOURCE = '00000000-0000-4000-8000-000000000031';
const STAGE_INSTANCE = '00000000-0000-4000-8000-000000000032';
const VIEW_ACTIVE = '00000000-0000-4000-8000-000000000041';

/** Собирает текст параметризованного Prisma.Sql для проверок SQL-шаблона. */
function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

/**
 * Имитация классового NestJS-провайдера `ProjectWorkflowBridgeProvider`,
 * чей метод `expandStageIdsBySource` обращается к `this.prisma` (#1763).
 */
class ClassWorkflowBridge {
  private readonly prisma = { copies: [STAGE_INSTANCE] };

  /** Возвращает исходные ID стадий и их экземплярные копии через `this.prisma`. */
  async expandStageIdsBySource(stageIds: readonly string[]): Promise<string[]> {
    return [...new Set([...stageIds, ...this.prisma.copies])];
  }
}

describe('buildProjectTreeWhereSql — сохранение this у workflowBridge (#1763)', () => {
  it('сохраняет контекст this при фильтрации через saved view (viewId) со stage', async () => {
    const savedViews = {
      canView: vi.fn(),
      resolveFilterTree: vi.fn().mockResolvedValue({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'stage', op: 'in', value: [STAGE_SOURCE] }],
      } satisfies FilterGroup),
    };

    const { sql, hasArchivedRule } = await buildProjectTreeWhereSql(
      USER,
      { viewId: VIEW_ACTIVE },
      {
        savedViews: savedViews as never,
        workflowBridge: new ClassWorkflowBridge() as never,
      },
    );

    expect(hasArchivedRule).toBe(false);
    expect(sql).toBeDefined();
    expect(textOf(sql!)).toContain('p.stage_id = ANY(?::uuid[])');
    expect(sql!.values).toContainEqual([STAGE_SOURCE, STAGE_INSTANCE]);
  });

  it('сохраняет контекст this при прямом filterTree со stage eq', async () => {
    const { sql } = await buildProjectTreeWhereSql(
      USER,
      {
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'stage', op: 'eq', value: STAGE_SOURCE }],
        },
      },
      { workflowBridge: new ClassWorkflowBridge() as never },
    );

    expect(sql).toBeDefined();
    expect(textOf(sql!)).toContain('p.stage_id = ANY(?::uuid[])');
    expect(sql!.values).toContainEqual([STAGE_SOURCE, STAGE_INSTANCE]);
  });

  it('корректно работает без expandStageIdsBySource у workflowBridge', async () => {
    const { sql } = await buildProjectTreeWhereSql(
      USER,
      {
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'stage', op: 'in', value: [STAGE_SOURCE] }],
        },
      },
      { workflowBridge: {} as never },
    );

    expect(sql).toBeDefined();
    expect(textOf(sql!)).toContain('p.stage_id = ANY(?::uuid[])');
    expect(sql!.values).toContainEqual([STAGE_SOURCE]);
  });
});
