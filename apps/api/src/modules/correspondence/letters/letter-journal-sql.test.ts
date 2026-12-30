import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type ListLettersQuery } from '@nodus/contracts';

import {
  extractJournalStages,
  hasJournalQueryParams,
  journalFiltersSql,
  presetSql,
  requiresMyActionSql,
} from './letter-journal-sql.js';
import { letterListSqlContext, letterSortSqlContext } from './letter-list-sql-context.js';
import { mapExportRow } from './letter-export-row.js';
import {
  canEditLetterRow,
  collectRequiresMyAction,
  extractCompanySignerIds,
  filterVisibleLetterIds,
  hasIncomingOnlyFields,
  orderUsersByIds,
  registrationValuesOf,
} from './letter-query-where.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const S_REG = '10000000-0000-4000-8000-000000000001';
const S_SEND = '10000000-0000-4000-8000-000000000002';
const S_CLOSE = '10000000-0000-4000-8000-000000000003';
const S_WORK = '10000000-0000-4000-8000-000000000004';
const S_ACQ = '10000000-0000-4000-8000-000000000005';
const ID1 = '20000000-0000-4000-8000-000000000001';
const ID2 = '20000000-0000-4000-8000-000000000002';

const userOf = (id: string, permissions: string[] = []): AuthUser =>
  ({ id, email: `${id}@nodus.by`, displayName: id, permissions }) as AuthUser;

describe('letter-journal-sql (#465)', () => {
  const stages = extractJournalStages([
    {
      id: S_REG,
      workflowId: 'w1',
      code: 'on_registration',
      sortOrder: 1,
      systemState: 'active',
      outcome: null,
      resultIssued: false,
    },
    {
      id: S_SEND,
      workflowId: 'w1',
      code: 'ready_to_send',
      sortOrder: 2,
      systemState: 'active',
      outcome: null,
      resultIssued: false,
    },
    {
      id: S_CLOSE,
      workflowId: 'w1',
      code: 'awaiting_close',
      sortOrder: 3,
      systemState: 'active',
      outcome: null,
      resultIssued: false,
    },
    {
      id: S_WORK,
      workflowId: 'w1',
      code: 'in_work',
      sortOrder: 4,
      systemState: 'active',
      outcome: null,
      resultIssued: false,
    },
    {
      id: S_ACQ,
      workflowId: 'w1',
      code: 'acquainting',
      sortOrder: 5,
      systemState: 'active',
      outcome: null,
      resultIssued: false,
    },
  ]);

  it('extractJournalStages классифицирует стадии канцелярии, закрытия и «Не отвечено» (без ознакомления)', () => {
    expect(stages.registrarStageIds).toEqual([S_REG, S_SEND]);
    expect(stages.awaitingCloseStageIds).toEqual([S_CLOSE]);
    expect(stages.unansweredStageIds).toEqual([S_REG, S_SEND, S_CLOSE, S_WORK]);
    expect(stages.unansweredStageIds).not.toContain(S_ACQ);
  });

  it('requiresMyActionSql добавляет очередь канцелярии только при canRegister=true', () => {
    const empSql = requiresMyActionSql(U1, false, stages.registrarStageIds).sql;
    expect(empSql).toContain('letter_action_holders');
    expect(empSql).not.toContain('registered_at IS NULL');

    const regSql = requiresMyActionSql(U1, true, stages.registrarStageIds).sql;
    expect(regSql).toContain('registered_at IS NULL');
    expect(regSql).toContain("direction = 'outgoing'");
  });

  it('presetSql строит SQL для всех 7 пресетов журналов', () => {
    const base = { userId: U1, canRegister: true, stages, today: '2026-12-01' };
    expect(presetSql('action_required', base).sql).toContain('letter_action_holders');
    expect(presetSql('unanswered', base).sql).toContain("lr.kind = 'reply_to'");
    expect(presetSql('unanswered', base).sql).toContain('cancelled');
    expect(presetSql('awaiting_my_close', base).sql).toContain('resolver_id');
    expect(
      presetSql('awaiting_my_close', { ...base, stages: { ...stages, awaitingCloseStageIds: [] } })
        .sql,
    ).toContain('FALSE');
    expect(presetSql('mine', { ...base, box: 'incoming' }).sql).toContain('addressee_id');
    expect(presetSql('mine', { ...base, box: 'outgoing' }).sql).toContain('created_by');
    const overdueSql = presetSql('overdue', base).sql;
    expect(overdueSql).toContain('response_deadline <');
    expect(overdueSql).toContain('executor_id');
    expect(overdueSql).toContain('resolver_id');
    expect(presetSql('confidential', base).sql).toContain('confidential = true');
    expect(presetSql('closed_unregistered', base).sql).toContain("system_state = 'closed'");
    expect(presetSql('closed_unregistered', { ...base, canRegister: false }).sql).toContain(
      'FALSE',
    );
  });

  it('journalFiltersSql и hasJournalQueryParams обрабатывают все поля фильтра и пустой портфель', () => {
    const full: ListLettersQuery = {
      limit: 20,
      box: 'incoming',
      projectId: ID1,
      counterpartyId: ID2,
      portfolioId: ID1,
      stageId: S_WORK,
      addresseeId: U1,
      executorId: U2,
      resolverId: U1,
      authorId: U2,
      receiptMethodId: ID1,
      sendMethodId: ID2,
      regDateFrom: '2026-01-01',
      regDateTo: '2026-12-31',
      deadlineFrom: '2026-06-01',
      deadlineTo: '2026-06-30',
      confidential: true,
    };
    expect(hasJournalQueryParams(full)).toBe(true);
    expect(hasJournalQueryParams({ limit: 20 })).toBe(false);

    const withPortfolio = journalFiltersSql(full, [ID1, ID2]);
    expect(withPortfolio).toHaveLength(15);
    const emptyPortfolio = journalFiltersSql({ limit: 20, portfolioId: ID1 }, []);
    expect(emptyPortfolio[0]?.sql).toBe('FALSE');
  });
});

describe('letterListSqlContext, letterSortSqlContext и mapExportRow (#465)', () => {
  it('контекст содержит все 19 системных полей, а sort-контекст сортирует regNumber по моменту регистрации', () => {
    const base = letterListSqlContext(new Map());
    expect(Object.keys(base.systemExpr)).toHaveLength(19);
    expect(base.systemExpr.regNumber?.cast).toBe('text');
    expect(base.systemExpr.assignmentsCount?.cast).toBe('numeric');
    expect(base.systemExpr.spentMinutes?.cast).toBe('numeric');

    const sorted = letterSortSqlContext(base);
    expect(sorted.systemExpr.regNumber?.cast).toBe('timestamptz');
    expect(sorted.systemExpr.regNumber?.expr.sql).toContain(
      'COALESCE(l.registered_at, l.received_at)',
    );
  });

  it('sentAt переводит l.sent_at в день компании с COALESCE на l.their_date (#1337)', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'America/New_York');
    try {
      const expr = letterListSqlContext(new Map()).systemExpr.sentAt?.expr;
      expect(expr?.sql).toContain('COALESCE(to_char(l.sent_at AT TIME ZONE');
      expect(expr?.sql).toContain('l.their_date::text)');
      expect(expr?.values).toContain('America/New_York');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('mapExportRow нормализует все поля строки выгрузки', () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    const mapped = mapExportRow({
      id: ID1,
      regNumber: 'Вх-1/2026',
      regDate: now,
      subject: 'Тема',
      counterpartyId: ID2,
      theirDate: null,
      sentAt: now,
      createdAt: now,
      responseDeadline: now,
      addresseeId: U1,
      executorId: U2,
      resolverId: U1,
      createdBy: U1,
      signedById: U2,
      receiptMethodId: ID1,
      sendMethodId: ID2,
      assignmentsTotal: 3,
      assignmentsClosed: 2,
      assignmentsSpentMinutes: 150,
      closedReason: null,
      typeId: ID1,
      projectId: ID2,
      stageId: S_WORK,
      customFields: {},
    });
    expect(mapped.regNumber).toBe('Вх-1/2026');
    expect(mapped.assignmentsTotal).toBe(3);
    expect(mapped.assignmentsSpentMinutes).toBe(150);
    expect(mapped.signedById).toBe(U2);
  });
});

describe('letter-query-where хелперы (#465)', () => {
  it('collectRequiresMyAction объединяет держателей и очередь канцелярии', () => {
    const registrar = userOf(U1, [Permission.CORRESPONDENCE_REGISTER]);
    const employee = userOf(U2, []);
    const rows = [
      {
        id: ID1,
        direction: 'incoming',
        registeredAt: null,
        systemState: 'backlog',
        stageId: S_WORK,
      },
      { id: ID2, direction: 'outgoing', registeredAt: null, systemState: 'active', stageId: S_REG },
    ] as never[];

    expect([...collectRequiresMyAction(registrar, rows, new Set(), new Set([S_REG]))]).toEqual([
      ID1,
      ID2,
    ]);
    expect([...collectRequiresMyAction(employee, rows, new Set([ID2]), new Set([S_REG]))]).toEqual([
      ID2,
    ]);
  });

  it('вспомогательные функции правки, подписантов и видимости работают корректно', () => {
    const reg = userOf(U1, [Permission.CORRESPONDENCE_REGISTER]);
    const row = {
      id: ID1,
      direction: 'outgoing',
      systemState: 'backlog',
      createdBy: U2,
      registeredAt: null,
      confidential: false,
      addresseeId: null,
      registrarId: null,
      executorId: null,
      resolverId: null,
      signedById: null,
      counterpartyId: ID2,
      signerId: null,
      theirNumber: null,
      theirDate: null,
      subject: 'Черновик',
      receiptMethodId: null,
      projectId: null,
      responseDeadline: null,
      deletedAt: null,
    } as never;

    expect(registrationValuesOf(row).subject).toBe('Черновик');
    expect(registrationValuesOf(row).addresseeId).toBeNull();
    expect(canEditLetterRow(userOf(U2), row, [])).toBe(true);
    expect(canEditLetterRow(reg, row, [])).toBe(false);
    expect(hasIncomingOnlyFields({ theirNumber: '123' })).toBe(true);
    expect(hasIncomingOnlyFields({ subject: 'Новая тема' })).toBe(false);
    expect(
      extractCompanySignerIds([
        { id: '00000000-0000-5000-a000-000000004641', companyValue: [U2, 123, U1] },
      ]),
    ).toEqual([U2, U1]);
    expect(
      orderUsersByIds(
        [U2, U1],
        [
          { id: U1, displayName: 'А', avatarUrl: null },
          { id: U2, displayName: 'Б', avatarUrl: null },
        ],
      ).map((u) => u.id),
    ).toEqual([U2, U1]);
    expect([...filterVisibleLetterIds(userOf(U2), [row], [])]).toEqual([ID1]);
  });

  it('скрытые секретные проекты отдают FALSE в journalFiltersSql и маскируются в letterListSqlContext', () => {
    const hidden = ['90000000-0000-4000-8000-000000000009'];
    const filters = journalFiltersSql({ projectId: hidden[0], limit: 20 }, undefined, hidden);
    expect(filters[0]?.sql).toBe('FALSE');

    const ctx = letterListSqlContext(new Map(), hidden);
    expect(ctx.systemExpr.project?.expr.sql).toContain('CASE WHEN l.project_id = ANY');
  });
});
