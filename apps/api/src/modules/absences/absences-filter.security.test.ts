import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { ABSENCE_EVAL_SPEC } from './absence-filter.helper.js';
import type { AbsenceScope } from './absence-access.service.js';
import { AbsencesQueryService } from './absences-query.service.js';
import type { AbsenceRecord } from './absences.repository.js';

const U_ME = '00000000-0000-4000-8000-000000000001';
const U_SUB = '00000000-0000-4000-8000-000000000002';
const U_STRANGER = '00000000-0000-4000-8000-000000000003';
const DEPT_1 = '00000000-0000-4000-8000-000000000101';
const DEPT_2 = '00000000-0000-4000-8000-000000000102';
const VIEW_1 = '00000000-0000-4000-8000-000000000201';

const ME_USER = { id: U_ME, permissions: ['directory.read'] } as unknown as AuthUser;

function makeRecord(patch: Partial<AbsenceRecord>): AbsenceRecord {
  return {
    id: '00000000-0000-4000-8000-000000000900',
    userId: U_STRANGER,
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-10',
    endDate: '2026-12-12',
    startTime: null,
    endTime: null,
    comment: 'Приватный комментарий',
    substituteId: null,
    createdById: U_STRANGER,
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    employeeSeenAt: null,
    employeeSeenTier: null,
    reminderSentAt: null,
    dueReminderSentAt: null,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...patch,
  };
}

function makeService(records: AbsenceRecord[], scope: AbsenceScope) {
  const repo = { findWindow: vi.fn(async () => records) };
  const access = { scopeOf: vi.fn(async () => scope) };
  const profiles = { findRefs: vi.fn(async () => []) };
  const historyLog = { list: vi.fn(async () => []) };
  const org = {
    departmentOf: vi.fn(async (uid: string) => (uid === U_ME || uid === U_SUB ? DEPT_1 : DEPT_2)),
  };
  const savedViews = {
    canView: vi.fn(),
    resolveFilterTree: vi.fn(async (): Promise<FilterGroup> => ({
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'confirmed' }],
    })),
  };
  const actorResolver = {
    resolveTokens: vi.fn(async () => ({
      userIdsByToken: new Map([
        ['me', [U_ME]],
        [`dept:${DEPT_1}:1`, [U_ME, U_SUB]],
      ]),
      deptIdsByToken: new Map([[`dept:${DEPT_1}:1`, [DEPT_1]]]),
    })),
  };
  const service = new AbsencesQueryService(
    repo as never,
    access as never,
    profiles as never,
    historyLog as never,
    org as never,
    savedViews as never,
    actorResolver as never,
  );
  return { service, org, savedViews, actorResolver };
}

describe('AbsencesQueryService Контур Б — Zero-Oracle безопасность (I-F4, #1319)', () => {
  it('покрывает все системные поля LIST_SYSTEM_FIELDS_BY_ENTITY.absence', () => {
    for (const field of LIST_SYSTEM_FIELDS_BY_ENTITY.absence) {
      expect(ABSENCE_EVAL_SPEC.fields[field]).toBeDefined();
    }
  });

  it('zero-oracle: фильтр type = "absenteeism" не раскрывает чужие прогулы обычному сотруднику', async () => {
    const strangerAbsent = makeRecord({
      id: '00000000-0000-4000-8000-000000000901',
      userId: U_STRANGER,
      type: 'absenteeism',
    });
    const strangerVacation = makeRecord({
      id: '00000000-0000-4000-8000-000000000902',
      userId: U_STRANGER,
      type: 'vacation',
    });
    const subAbsent = makeRecord({
      id: '00000000-0000-4000-8000-000000000903',
      userId: U_SUB,
      type: 'absenteeism',
    });
    const myAbsent = makeRecord({
      id: '00000000-0000-4000-8000-000000000904',
      userId: U_ME,
      type: 'absenteeism',
    });

    const { service } = makeService([strangerAbsent, strangerVacation, subAbsent, myAbsent], {
      actorId: U_ME,
      all: false,
      subordinateIds: new Set([U_SUB]),
    });

    // Попытка найти чужие прогулы через `eq`
    const eqRes = await service.list(
      {
        from: '2026-12-01',
        to: '2026-12-31',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'type', op: 'eq', value: 'absenteeism' }],
        },
      },
      ME_USER,
    );
    expect(eqRes.items.map((x) => x.id)).toEqual([subAbsent.id, myAbsent.id]);
    expect(eqRes.items.find((x) => x.id === strangerAbsent.id)).toBeUndefined();

    // Попытка найти чужие прогулы через `in`
    const inRes = await service.list(
      {
        from: '2026-12-01',
        to: '2026-12-31',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'type', op: 'in', value: ['absenteeism'] }],
        },
      },
      ME_USER,
    );
    expect(inRes.items.map((x) => x.id)).toEqual([subAbsent.id, myAbsent.id]);
  });

  it('сотрудник с правом просмотра всех (all: true) видит все прогулы, но без права — чужой прогул виден только как other', async () => {
    const strangerAbsent = makeRecord({
      id: '00000000-0000-4000-8000-000000000901',
      userId: U_STRANGER,
      type: 'absenteeism',
    });

    const regular = makeService([strangerAbsent], {
      actorId: U_ME,
      all: false,
      subordinateIds: new Set(),
    });
    const otherRes = await regular.service.list(
      {
        from: '2026-12-01',
        to: '2026-12-31',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'type', op: 'eq', value: 'other' }],
        },
      },
      ME_USER,
    );
    expect(otherRes.items).toHaveLength(1);
    expect(otherRes.items[0]?.type).toBe('other');
    expect(otherRes.items[0]?.comment).toBeNull();

    const hr = makeService([strangerAbsent], {
      actorId: U_ME,
      all: true,
      subordinateIds: new Set(),
    });
    const hrRes = await hr.service.list(
      {
        from: '2026-12-01',
        to: '2026-12-31',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'type', op: 'eq', value: 'absenteeism' }],
        },
      },
      ME_USER,
    );
    expect(hrRes.items).toHaveLength(1);
    expect(hrRes.items[0]?.type).toBe('absenteeism');
  });

  it('поддерживает user, department (через deptIdsByToken и UUID), dateFrom/dateTo, hasAbsence и viewId', async () => {
    const rec1 = makeRecord({
      id: '00000000-0000-4000-8000-000000000911',
      userId: U_SUB,
      type: 'vacation',
      status: 'confirmed',
      startDate: '2026-12-05',
      endDate: '2026-12-10',
    });
    const rec2 = makeRecord({
      id: '00000000-0000-4000-8000-000000000912',
      userId: U_STRANGER,
      type: 'vacation',
      status: 'planned',
      startDate: '2026-12-20',
      endDate: null,
    });

    const { service, savedViews, actorResolver, org } = makeService([rec1, rec2], {
      actorId: U_ME,
      all: false,
      subordinateIds: new Set([U_SUB]),
    });

    const res = await service.list(
      {
        from: '2026-12-01',
        to: '2026-12-31',
        viewId: VIEW_1,
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'rule',
              field: 'department',
              op: 'in',
              value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: true }],
            },
            { kind: 'rule', field: 'hasAbsence', op: 'eq', value: true },
            { kind: 'rule', field: 'dateFrom', op: 'gte', value: '2026-12-01' },
            { kind: 'rule', field: 'dateTo', op: 'not_empty' },
          ],
        },
      },
      ME_USER,
    );

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_1, 'absence', ME_USER);
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(org.departmentOf).toHaveBeenCalled();
    expect(res.items.map((x) => x.id)).toEqual([rec1.id]);
  });

  it('отклоняет неизвестное поле (например, приватный comment) ошибкой 422 даже на пустом окне', async () => {
    const { service } = makeService([], {
      actorId: U_ME,
      all: false,
      subordinateIds: new Set(),
    });

    await expect(
      service.list(
        {
          from: '2026-12-01',
          to: '2026-12-31',
          filterTree: {
            kind: 'group',
            logic: 'and',
            items: [{ kind: 'rule', field: 'comment', op: 'contains', value: 'тайна' }],
          },
        },
        ME_USER,
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof DomainException && err.code === ErrorCode.LIST_FIELD_INVALID,
    );
  });
});
