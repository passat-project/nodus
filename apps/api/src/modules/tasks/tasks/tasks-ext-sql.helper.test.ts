import { describe, expect, it } from 'vitest';
import type { ListTasksQuery } from '@nodus/contracts';

import { groupKeySql, orderSql } from '../../../core/lists/list-ext-sql.js';
import { buildTaskFeedFiltersSql, taskListSqlContext } from './tasks-ext-sql.helper.js';

/** Unit-тесты SQL-хелперов списка задач (#1916: W1-01-1 INT4 overflow и W1-01-2 поле creator). */
describe('tasks-ext-sql.helper (#1916)', () => {
  const ME = '11111111-1111-4111-8111-111111111111';
  const NOW = new Date('2026-12-28T00:00:00.000Z');

  describe('buildTaskFeedFiltersSql — защита от INT4 overflow (W1-01-1)', () => {
    it('не добавляет t.number = ::int для длинных чисел > 2_147_483_647 (телефон/УНП)', () => {
      const filters = buildTaskFeedFiltersSql(
        { search: '375291234567' } as ListTasksQuery,
        ME,
        NOW,
      );
      expect(filters).toHaveLength(1);
      const sqlText = filters[0]!.strings.join('?');
      expect(sqlText).toContain("replace(lower(COALESCE(t.title, '')), 'ё', 'е') LIKE");
      expect(sqlText).not.toContain('t.number =');
      expect(sqlText).not.toContain('::int');
    });

    it('не добавляет ::int для 2147483648 (граница INT4 + 1), но добавляет для 2147483647 и ПП-42', () => {
      const over = buildTaskFeedFiltersSql({ search: '2147483648' } as ListTasksQuery, ME, NOW);
      expect(over[0]!.strings.join('?')).not.toContain('t.number =');

      const maxInt = buildTaskFeedFiltersSql({ search: '2147483647' } as ListTasksQuery, ME, NOW);
      expect(maxInt[0]!.strings.join('?')).toContain('t.number =');
      expect(maxInt[0]!.values).toContain(2147483647);

      const code = buildTaskFeedFiltersSql({ search: 'ПП-42' } as ListTasksQuery, ME, NOW);
      expect(code[0]!.strings.join('?')).toContain('t.number =');
      expect(code[0]!.values).toContain(42);
    });
  });

  describe('taskListSqlContext — поддержка creator, systemState, completedAt (W1-01-2)', () => {
    it('строит ORDER BY и GROUP BY для поля creator без ошибки 422', () => {
      const ctx = taskListSqlContext(new Map());

      const order = orderSql([{ field: 'creator', dir: 'asc' }], ctx);
      expect(order.strings.join('?')).toContain('t.creator_id');

      const groupKey = groupKeySql('creator', ctx);
      expect(groupKey.strings.join('?')).toContain('t.creator_id');

      const orderState = orderSql([{ field: 'systemState', dir: 'desc' }], ctx);
      expect(orderState.strings.join('?')).toContain('t.system_state');

      const orderCompleted = orderSql([{ field: 'completedAt', dir: 'desc' }], ctx);
      expect(orderCompleted.strings.join('?')).toContain('t.completed_at');
    });
  });
});
