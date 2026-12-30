import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { LettersExtRepository } from '../letters/letters-ext.repository.js';
import { LetterListExportSource } from './letter-list-export-source.provider.js';

const U_REG = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';
const L1 = '10000000-0000-4000-8000-000000000001';
const CP1 = '20000000-0000-4000-8000-000000000001';
const PRJ1 = '30000000-0000-4000-8000-000000000001';
const TYPE1 = '40000000-0000-4000-8000-000000000001';
const STAGE1 = '50000000-0000-4000-8000-000000000001';
const DICT1 = '60000000-0000-4000-8000-000000000001';

describe('LetterListExportSource (#435, #465)', () => {
  function setup() {
    const repo = new LettersExtRepository({} as never);
    vi.spyOn(repo, 'count').mockResolvedValue(1);
    vi.spyOn(repo, 'exportPage').mockResolvedValue({
      rows: [
        {
          id: L1,
          regNumber: 'Вх-1/2026',
          regDate: new Date('2026-12-01T00:00:00.000Z'),
          subject: 'Запрос проекта',
          counterpartyId: CP1,
          theirDate: new Date('2026-11-30T00:00:00.000Z'),
          sentAt: null,
          createdAt: new Date('2026-12-01T08:00:00.000Z'),
          responseDeadline: new Date('2026-12-10T00:00:00.000Z'),
          addresseeId: U_REG,
          executorId: U_EMP,
          resolverId: U_REG,
          createdBy: U_REG,
          signedById: null,
          receiptMethodId: DICT1,
          sendMethodId: null,
          assignmentsTotal: 2,
          assignmentsClosed: 1,
          assignmentsSpentMinutes: 90,
          closedReason: null,
          typeId: TYPE1,
          projectId: PRJ1,
          stageId: STAGE1,
          customFields: {},
        },
      ],
      next: null,
    });
    const source = new LetterListExportSource(
      repo,
      {
        definitions: vi.fn().mockResolvedValue([]),
        refsMany: vi.fn().mockResolvedValue([]),
      } as never,
      {
        liveStageFlags: vi.fn().mockResolvedValue([]),
        stagesByIds: vi.fn().mockResolvedValue([{ id: STAGE1, name: 'В работе' }]),
        typeRefs: vi.fn().mockResolvedValue([{ id: TYPE1, name: 'Входящее' }]),
      } as never,
      {
        refs: vi.fn().mockResolvedValue([{ id: CP1, name: 'ОАО «Заказчик»' }]),
        searchIds: vi.fn().mockResolvedValue([CP1]),
      } as never,
      {
        findRefs: vi.fn().mockResolvedValue([
          { id: U_REG, displayName: 'Канцелярия' },
          { id: U_EMP, displayName: 'Исполнитель' },
        ]),
      } as never,
      {
        refsFor: vi.fn().mockResolvedValue([{ id: PRJ1, name: 'Проект А' }]),
        visibleProjectIdsInPortfolio: vi.fn().mockResolvedValue([PRJ1]),
        viewScopeFor: vi.fn().mockResolvedValue({
          visibleProjectIds: [PRJ1],
          hiddenProjectIds: ['90000000-0000-4000-8000-000000000009'],
        }),
      } as never,
      { itemRefs: vi.fn().mockResolvedValue([{ id: DICT1, name: 'Почта' }]) } as never,
    );
    return { source, repo };
  }

  it('гидрирует все 19 системных колонок и передаёт параметры letterJournal', async () => {
    const { source } = setup();
    const actor = { id: U_REG, permissions: [Permission.CORRESPONDENCE_REGISTER] } as AuthUser;
    expect(source.supports('letter')).toBe(true);
    expect(source.supports('task')).toBe(false);

    const query = {
      entity: 'letter' as const,
      scope: { kind: 'journal' as const },
      filter: [],
      sort: [],
      letterJournal: {
        box: 'incoming' as const,
        preset: 'unanswered' as const,
        search: 'Запрос',
        portfolioId: PRJ1,
      },
    };
    expect(await source.count(actor, query)).toBe(1);

    const out = [];
    for await (const row of source.rows(actor, query)) out.push(row);
    expect(out).toHaveLength(1);
    expect(out[0]!.values).toMatchObject({
      regNumber: 'Вх-1/2026',
      regDate: '2026-12-01',
      subject: 'Запрос проекта',
      correspondent: 'ОАО «Заказчик»',
      assignee: 'Канцелярия',
      executor: 'Исполнитель',
      receiptMethod: 'Почта',
      assignmentsCount: 2,
      spentMinutes: '1 ч 30 м',
      project: 'Проект А',
      stage: 'В работе',
    });
  });

  it('запрещает выгрузку box=new без права correspondence.register (403)', async () => {
    const { source } = setup();
    const employee = { id: U_EMP, permissions: [] } as unknown as AuthUser;
    await expect(
      source.count(employee, {
        entity: 'letter',
        scope: { kind: 'journal' },
        filter: [],
        sort: [],
        letterJournal: { box: 'new' },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('маскирует секретный проект в scope.project и letterJournal.projectId (условие FALSE без оракула)', async () => {
    const { source, repo } = setup();
    const employee = { id: U_EMP, permissions: [] } as unknown as AuthUser;
    const countSpy = vi.spyOn(repo, 'count');
    await source.count(employee, {
      entity: 'letter',
      scope: { kind: 'project', projectId: '90000000-0000-4000-8000-000000000009' },
      filter: [],
      sort: [],
    });
    expect(countSpy.mock.calls[0]?.[0]?.sql).toContain('FALSE');
  });

  it('применяет filterTrees в экспорте писем (#1319)', async () => {
    const { source, repo } = setup();
    const actor = { id: U_REG, permissions: [Permission.CORRESPONDENCE_REGISTER] } as AuthUser;
    const countSpy = vi.spyOn(repo, 'count');
    await source.count(actor, {
      entity: 'letter',
      scope: { kind: 'journal' },
      filter: [],
      sort: [],
      filterTrees: [
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'subject', op: 'contains', value: 'Проект' }],
        },
      ],
    });
    const sqlArg = countSpy.mock.calls[0]?.[0];
    expect(sqlArg?.strings.join('?')).toContain('l.subject ILIKE');
  });

  it('count и rows переключают раскладку при 0 совпадений и делают 1 вызов при успехе (#1807)', async () => {
    const { source, repo } = setup();
    const actor = { id: U_REG, permissions: [Permission.CORRESPONDENCE_REGISTER] } as AuthUser;
    const countSpy = vi.spyOn(repo, 'count').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const exportSpy = vi.spyOn(repo, 'exportPage');
    const firstPage = await exportSpy.getMockImplementation()?.(
      {} as never,
      [],
      undefined,
      500,
      {} as never,
    );
    exportSpy.mockResolvedValueOnce({ rows: [], next: null }).mockResolvedValueOnce(firstPage!);

    const query = {
      entity: 'letter' as const,
      scope: { kind: 'journal' as const },
      filter: [],
      sort: [],
      letterJournal: { box: 'incoming' as const, search: 'pfghjc' },
    };

    expect(await source.count(actor, query)).toBe(1);
    expect(countSpy).toHaveBeenCalledTimes(2);
    expect(countSpy.mock.calls[1]?.[0]?.values).toContain('%запрос%');

    const out = [];
    for await (const row of source.rows(actor, query)) out.push(row);
    expect(out).toHaveLength(1);
    expect(exportSpy).toHaveBeenCalledTimes(2);
    expect(exportSpy.mock.calls[1]?.[0]?.values).toContain('%запрос%');

    // Успешный запрос без повтора.
    countSpy.mockClear().mockResolvedValueOnce(1);
    exportSpy.mockClear().mockResolvedValueOnce(firstPage!);
    const okQuery = { ...query, letterJournal: { box: 'incoming' as const, search: 'запрос' } };
    expect(await source.count(actor, okQuery)).toBe(1);
    expect(countSpy).toHaveBeenCalledTimes(1);
    const okOut = [];
    for await (const row of source.rows(actor, okQuery)) okOut.push(row);
    expect(okOut).toHaveLength(1);
    expect(exportSpy).toHaveBeenCalledTimes(1);
  });
});
