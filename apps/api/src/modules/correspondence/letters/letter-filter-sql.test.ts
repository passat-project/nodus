import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  actorTokenKey,
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import type { ResolvedActorResult } from '../../../core/ports/filter-actor-resolver.port.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import { letterFilterSqlSpec } from './letter-filter-sql.js';
import { LettersController } from './letters.controller.js';
import { LettersQueryService } from './letters-query.service.js';

function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const U1 = '00000000-0000-4000-8000-000000000001';
const CP1 = '10000000-0000-4000-8000-000000000001';
const PRJ1 = '20000000-0000-4000-8000-000000000001';
const SECRET_PRJ = '20000000-0000-4000-8000-000000000002';
const TYPE1 = '30000000-0000-4000-8000-000000000001';
const STAGE1 = '40000000-0000-4000-8000-000000000001';
const DICT1 = '50000000-0000-4000-8000-000000000001';
const DICT2 = '50000000-0000-4000-8000-000000000002';
const CF1 = '60000000-0000-4000-8000-000000000001';

const USER: AuthUser = {
  id: U1,
  email: 'u@nodus.by',
  displayName: 'User',
  permissions: [],
};

describe('letterFilterSqlSpec (#1319)', () => {
  it('покрывает все 19 системных полей LIST_SYSTEM_FIELDS_BY_ENTITY.letter и cf.*', () => {
    const defs = new Map<string, ListCfDef>([[CF1, { id: CF1, type: 'text', settings: {} }]]);
    const spec = letterFilterSqlSpec(defs, [SECRET_PRJ]);
    expect(Object.keys(spec.fields).sort()).toEqual(
      [...LIST_SYSTEM_FIELDS_BY_ENTITY.letter].sort(),
    );

    const resolved: ResolvedActorResult = {
      userIdsByToken: new Map([[actorTokenKey({ kind: 'me' }), [U1]]]),
      deptIdsByToken: new Map(),
    };
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'regNumber', op: 'contains', value: 'Вх-1' },
        { kind: 'rule', field: 'regDate', op: 'gte', value: '2026-12-01' },
        { kind: 'rule', field: 'correspondent', op: 'eq', value: CP1 },
        { kind: 'rule', field: 'subject', op: 'contains', value: 'Договор' },
        { kind: 'rule', field: 'sentAt', op: 'date_relative', value: { preset: 'today' } },
        { kind: 'rule', field: 'createdAt', op: 'lt', value: '2026-12-20T00:00:00.000Z' },
        {
          kind: 'rule',
          field: 'deadline',
          op: 'between',
          value: { from: '2026-12-01', to: '2026-12-31' },
        },
        { kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'executor', op: 'eq', value: U1 },
        { kind: 'rule', field: 'resolver', op: 'not_empty' },
        { kind: 'rule', field: 'author', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'signedBy', op: 'empty' },
        { kind: 'rule', field: 'receiptMethod', op: 'eq', value: DICT1 },
        { kind: 'rule', field: 'sendMethod', op: 'in', value: [DICT2] },
        { kind: 'rule', field: 'assignmentsCount', op: 'gt', value: 0 },
        { kind: 'rule', field: 'spentMinutes', op: 'lte', value: 120 },
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE1 },
        { kind: 'rule', field: 'project', op: 'eq', value: PRJ1 },
        { kind: 'rule', field: 'stage', op: 'in', value: [STAGE1] },
        { kind: 'rule', field: `cf.${CF1}`, op: 'eq', value: 'val' },
      ],
    };

    const sql = filterTreeSql(tree, spec, resolved, new Date('2026-12-15T10:00:00.000Z'));
    const text = textOf(sql);
    expect(text).toContain('l.reg_number ILIKE');
    expect(text).toContain('l.reg_date >= ?::date');
    expect(text).toContain('l.counterparty_id = ?::uuid');
    expect(text).toContain('l.subject ILIKE');
    expect(text).toContain('COALESCE((l.sent_at AT TIME ZONE ?)::date, l.their_date)');
    expect(text).toContain('l.created_at < ?::timestamptz');
    expect(text).toContain('l.response_deadline >= ?::date');
    expect(text).toContain('l.addressee_id = ANY(?::uuid[])');
    expect(text).toContain('l.executor_id = ANY(?::uuid[])');
    expect(text).toContain('l.resolver_id IS NOT NULL');
    expect(text).toContain('l.created_by = ANY(?::uuid[])');
    expect(text).toContain('l.signed_by_id IS NULL');
    expect(text).toContain('l.receipt_method_id = ?::uuid');
    expect(text).toContain('l.send_method_id = ANY(?::uuid[])');
    expect(text).toContain('l.assignments_total > ?::numeric');
    expect(text).toContain('l.assignments_spent_minutes <= ?::numeric');
    expect(text).toContain('l.type_id = ?::uuid');
    expect(text).toContain('CASE WHEN l.project_id = ANY(');
    expect(text).toContain('l.stage_id = ANY(?::uuid[])');
    expect(text).toContain('l.custom_fields @>');
  });

  it('отклоняет чужое поле кодом 422 LIST_FIELD_INVALID', () => {
    const spec = letterFilterSqlSpec(new Map());
    expect(() =>
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'folder', op: 'eq', value: PRJ1 }],
        },
        spec,
      ),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 }),
    );
  });
});

describe('GET /letters/stages (#1319)', () => {
  it('LettersController регистрирует @Get("stages") строго до @Get(":id") и делегирует в query.stages', async () => {
    const methods = Object.getOwnPropertyNames(LettersController.prototype);
    const stagesIdx = methods.indexOf('stages');
    const detailIdx = methods.indexOf('detail');
    expect(stagesIdx).toBeGreaterThan(-1);
    expect(detailIdx).toBeGreaterThan(-1);
    expect(stagesIdx).toBeLessThan(detailIdx);

    const stagesPath = Reflect.getMetadata(PATH_METADATA, LettersController.prototype.stages);
    const detailPath = Reflect.getMetadata(PATH_METADATA, LettersController.prototype.detail);
    expect(stagesPath).toBe('stages');
    expect(detailPath).toBe(':id');

    const expected = [
      {
        id: STAGE1,
        name: 'На резолюции',
        order: 0,
        systemState: 'active',
        color: 'blue',
        typeId: TYPE1,
        typeName: 'Входящее',
      },
    ];
    const queryMock = { stages: vi.fn().mockResolvedValue(expected) };
    const controller = new LettersController(
      queryMock as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(controller.stages(USER)).resolves.toEqual(expected);
    expect(queryMock.stages).toHaveBeenCalledWith(USER);
  });

  it('LettersQueryService.stages возвращает каталог живых стадий писем из PROCESS_CATALOG_READER', async () => {
    const catalog = {
      stagesCatalog: vi.fn().mockResolvedValue([
        {
          id: STAGE1,
          workflowId: 'wf-1',
          code: 'on_resolution',
          name: 'На резолюции',
          color: 'blue',
          sortOrder: 1,
          systemState: 'active',
          outcome: null,
          isInitial: false,
          archivedAt: null,
          typeId: TYPE1,
          typeName: 'Входящее',
        },
        {
          id: '40000000-0000-4000-8000-000000000002',
          workflowId: 'wf-1',
          code: 'closed',
          name: 'Закрыто',
          color: 'green',
          sortOrder: 5,
          systemState: 'closed',
          outcome: 'success',
          isInitial: false,
          archivedAt: null,
          typeId: TYPE1,
          typeName: 'Входящее',
        },
      ]),
    };

    const service = new LettersQueryService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      catalog as never,
    );

    const stages = await service.stages(USER);
    expect(catalog.stagesCatalog).toHaveBeenCalledWith({ category: 'letter', viewerId: U1 });
    expect(stages).toEqual([
      {
        id: STAGE1,
        name: 'На резолюции',
        order: 1,
        systemState: 'active',
        color: 'blue',
        typeId: TYPE1,
        typeName: 'Входящее',
      },
      {
        id: '40000000-0000-4000-8000-000000000002',
        name: 'Закрыто',
        order: 5,
        systemState: 'closed',
        color: 'green',
        outcome: 'success',
        typeId: TYPE1,
        typeName: 'Входящее',
      },
    ]);
  });
});
