import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersMainDocumentService } from '../letters/letters-main-document.service.js';
import { LettersOutgoingService } from '../letters/letters-outgoing.service.js';
import { LetterListExportSource } from '../ports/letter-list-export-source.provider.js';
import { LetterRefReaderProvider } from '../ports/letter-ref-reader.provider.js';
import { LetterPressEvents } from '../workflow/letter-press-events.js';
import { isLetterProjectSecret } from './letter-secret-project-access.js';

const LETTER_ID = '00000000-0000-4000-8000-000000000501';
const SECRET_PROJECT = '00000000-0000-4000-8000-000000000577';
const REGISTRAR = {
  id: '00000000-0000-4000-8000-000000000502',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;
const OUTSIDER = {
  id: '00000000-0000-4000-8000-000000000509',
  displayName: 'Посторонний',
  permissions: [],
} as unknown as AuthUser;

const makeRow = (overrides: Partial<LetterDetailRow> = {}): LetterDetailRow =>
  ({
    id: LETTER_ID,
    typeId: '00000000-0000-4000-8000-000000000599',
    registeredAt: new Date('2026-12-20T10:00:00.000Z'),
    addresseeId: null,
    counterpartyId: null,
    signerId: null,
    theirNumber: null,
    theirDate: null,
    subject: 'Секретное письмо',
    receiptMethodId: null,
    projectId: SECRET_PROJECT,
    responseDeadline: null,
    customFields: {},
    deletedAt: null,
    registrarId: REGISTRAR.id,
    confidential: true,
    direction: 'incoming',
    systemState: 'active',
    ...overrides,
  }) as unknown as LetterDetailRow;

/** Тесты гейта видимости закрытых проектов для экспорта, фильтров, replyTo и основного документа (#2038). */
describe('letter-secret-project-access и смежные точки correspondence (#2038)', () => {
  it('isLetterProjectSecret использует visibilityOf (независимо от флага projects) и fail-closed при пустом knowledgeStates', async () => {
    expect(
      await isLetterProjectSecret(SECRET_PROJECT, {
        visibilityOf: vi.fn(async () => 'secret' as const),
        knowledgeStates: vi.fn(async () => new Map()),
      } as never),
    ).toBe(true);
    expect(
      await isLetterProjectSecret(SECRET_PROJECT, {
        visibilityOf: vi.fn(async () => 'open' as const),
      } as never),
    ).toBe(false);
    expect(
      await isLetterProjectSecret(SECRET_PROJECT, {
        knowledgeStates: vi.fn(async () => new Map()),
      } as never),
    ).toBe(true);
  });

  it('LettersMainDocumentService.set, LettersOutgoingService.create(replyTo), LetterRefReaderProvider и LetterListExportSource блокируют скрытый проект', async () => {
    const hiddenProjects = {
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [SECRET_PROJECT],
      })),
      freshViewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [SECRET_PROJECT],
      })),
    };

    // 1. LettersMainDocumentService.set — 404 даже для канцелярии, исключённой из закрытого проекта.
    const mainDoc = new LettersMainDocumentService(
      {} as never,
      {
        visibleRow: vi.fn(async () => {
          throw new Error('NOT_FOUND_CHECK');
        }),
      } as never,
      { run: vi.fn() } as never,
      {} as never,
      {} as never,
      undefined,
      hiddenProjects as never,
    );
    await expect(mainDoc.set(REGISTRAR, LETTER_ID, 'att-1')).rejects.toThrow('NOT_FOUND_CHECK');

    // 2. LettersOutgoingService.create с replyToLetterId скрытого закрытого проекта → 404.
    const outRepo = {
      findDetailById: vi.fn(async () => makeRow({ confidential: true, projectId: SECRET_PROJECT })),
      participants: vi.fn(async () => [{ userId: OUTSIDER.id }]),
    };
    const outgoing = new LettersOutgoingService(
      outRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        resolveType: vi.fn(async () => ({
          id: 't-out',
          workflowId: 'wf-1',
          direction: 'outgoing',
          archivedAt: null,
        })),
        liveStages: vi.fn(async () => [{ id: 's-1', isInitial: true, systemState: 'backlog' }]),
        publishedForm: vi.fn(async () => null),
      } as never,
      {} as never,
      hiddenProjects as never,
      { definitions: vi.fn(async () => []) } as never,
    );
    await expect(
      outgoing.create(OUTSIDER, {
        typeId: 't-out',
        subject: 'Ответ',
        replyToLetterId: LETTER_ID,
      } as never),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 3. LetterRefReaderProvider.countMatchingFilter включает предикат hiddenProjectIds в SQL.
    const queryRaw = vi.fn<(sql: unknown) => Promise<Array<{ count: number }>>>(async () => [
      { count: 0 },
    ]);
    const refReader = new LetterRefReaderProvider(
      { $queryRaw: queryRaw } as never,
      {} as never,
      hiddenProjects as never,
    );
    await refReader.countMatchingFilter({ actor: OUTSIDER, defs: new Map() } as never);
    const sqlArg = queryRaw.mock.calls[0]?.[0] as { values?: unknown[] } | undefined;
    expect(JSON.stringify(sqlArg?.values ?? [])).toContain(SECRET_PROJECT);

    // 4. LetterListExportSource.count включает предикат hiddenProjectIds в SQL выгрузки CSV.
    const countFn = vi.fn<(sql: unknown) => Promise<number>>(async () => 0);
    const exportSource = new LetterListExportSource(
      { frameSql: vi.fn(() => []), count: countFn } as never,
      { definitions: vi.fn(async () => []) } as never,
      { liveStageFlags: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      hiddenProjects as never,
    );
    await exportSource.count(OUTSIDER, {
      entity: 'letter',
      scope: { kind: 'all' },
      filter: [],
      columns: [],
    } as never);
    const whereSql = countFn.mock.calls[0]?.[0] as { values?: unknown[] } | undefined;
    expect(JSON.stringify(whereSql?.values ?? [])).toContain(SECRET_PROJECT);
  });

  it('LetterPressEvents отсекает исключённого из закрытого проекта из WS-аудитории всех press-событий (#2038)', async () => {
    const memberId = '00000000-0000-4000-8000-000000000505';
    const letters = {
      findDetailById: vi.fn(async () =>
        makeRow({ resolverId: OUTSIDER.id, addresseeId: memberId, projectId: SECRET_PROJECT }),
      ),
      participants: vi.fn(async () => [{ userId: OUTSIDER.id }, { userId: memberId }]),
    };
    const emit = vi.fn(async () => undefined);
    const projects = { visibilityOf: vi.fn(async () => 'secret' as const) };
    const projectChat = {
      roster: vi.fn(async () => ({ managerId: memberId, memberIds: [memberId] })),
    };
    const membership = { holdersOf: vi.fn(async () => []) };
    const pressEvents = new LetterPressEvents(
      letters as never,
      { emit } as never,
      projects as never,
      projectChat as never,
      membership as never,
    );

    await pressEvents.completionBlocked(
      {} as never,
      { id: LETTER_ID } as never,
      memberId,
      {
        transitionName: 'Согласовать',
      },
      ['Причина'],
    );
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ audience: [] }),
      expect.anything(),
    );

    await pressEvents.started({} as never, { id: LETTER_ID } as never, {
      transitionName: 'Ознакомлен',
      participantIds: [OUTSIDER.id, memberId],
      broadcast: false,
      actorId: memberId,
    });
    expect(emit).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ audience: [memberId] }),
      expect.anything(),
    );
  });
});
