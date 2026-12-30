import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, Permission, type AuthUser } from '@nodus/contracts';

import { LetterAudienceService } from '../events/letter-audience.service.js';
import { LetterVisibilityProvider } from '../ports/letter-visibility.provider.js';
import { resolveLetterUpdateConfidential } from './letter-mutation.helpers.js';
import { LetterResolutionWriter } from './letter-resolution.writer.js';
import type { LetterDetailRow } from './letter-row.js';
import { LettersQueryService } from './letters-query.service.js';

const LETTER_ID = '00000000-0000-4000-8000-000000000401';
const SECRET_PROJECT = '00000000-0000-4000-8000-000000000477';
const REGISTRAR = {
  id: '00000000-0000-4000-8000-000000000402',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;
const OUTSIDER = {
  id: '00000000-0000-4000-8000-000000000409',
  displayName: 'Посторонний',
  permissions: [],
} as unknown as AuthUser;

const makeRow = (overrides: Partial<LetterDetailRow> = {}): LetterDetailRow =>
  ({
    id: LETTER_ID,
    typeId: '00000000-0000-4000-8000-000000000499',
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
    confidential: false,
    direction: 'incoming',
    systemState: 'active',
    ...overrides,
  }) as unknown as LetterDetailRow;

/** Тесты автоконфиденциальности и скрытия писем закрытых проектов (#2038). */
describe('Письма закрытых проектов (#2038)', () => {
  it('resolveLetterUpdateConfidential автоматически включает confidential при привязке к закрытому проекту', async () => {
    const repo = { replyTo: vi.fn(async () => null) };
    const validator = { isSecretProject: vi.fn(async () => true) };

    const res = await resolveLetterUpdateConfidential(
      { repo: repo as never, validator: validator as never },
      {} as never,
      REGISTRAR,
      LETTER_ID,
      makeRow({ confidential: false, projectId: null }),
      SECRET_PROJECT,
      undefined,
    );

    expect(res).toEqual({ effectiveConfidential: true, confidentialChanged: true });
  });

  it('resolveLetterUpdateConfidential запрещает снятие confidential=false для письма в закрытом проекте', async () => {
    const repo = { replyTo: vi.fn(async () => null) };
    const validator = { isSecretProject: vi.fn(async () => true) };

    await expect(
      resolveLetterUpdateConfidential(
        { repo: repo as never, validator: validator as never },
        {} as never,
        REGISTRAR,
        LETTER_ID,
        makeRow({ confidential: true, projectId: SECRET_PROJECT }),
        SECRET_PROJECT,
        false,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('LettersQueryService.visibleRow скрывает письмо закрытого проекта от неучастника (404 без оракула)', async () => {
    const repo = {
      findDetailById: vi.fn(async () =>
        makeRow({ confidential: false, projectId: SECRET_PROJECT }),
      ),
      participants: vi.fn(async () => []),
    };
    const projects = {
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [SECRET_PROJECT],
      })),
    };
    const query = new LettersQueryService(
      repo as never,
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
      undefined,
      undefined,
      undefined,
      projects as never,
    );

    await expect(query.visibleRow(OUTSIDER, LETTER_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('LetterResolutionWriter.apply автоматически выставляет confidential=true и адресную маршрутизацию при привязке к закрытому проекту', async () => {
    const letters = {
      participants: vi.fn(async () => []),
      update: vi.fn(async () => undefined),
      fileIds: vi.fn(async () => ['f-1']),
    };
    const events = { emit: vi.fn(async () => undefined) };
    const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
    const origins = { countCreatedFrom: vi.fn(async () => 0) };
    const projects = { assertProjectAttachable: vi.fn(async () => undefined) };
    const validator = {
      assertProjectAllowsType: vi.fn(async () => undefined),
      assertSecretProjectMembers: vi.fn(async () => undefined),
      isSecretProject: vi.fn(async () => true),
    };
    const press = { syncAdded: vi.fn(), syncRemoved: vi.fn() };
    const audience = { routingFor: vi.fn(async () => ({ audience: [REGISTRAR.id] })) };

    const writer = new LetterResolutionWriter(
      letters as never,
      events as never,
      profiles as never,
      origins as never,
      projects as never,
      validator as never,
      press as never,
      audience as never,
    );

    const res = await writer.apply(
      {} as never,
      makeRow({ confidential: false, projectId: null }),
      { projectId: SECRET_PROJECT },
      REGISTRAR.id,
      REGISTRAR,
    );

    expect(res).toEqual({ confidentialChanged: true });
    expect(letters.update).toHaveBeenCalledWith(
      expect.anything(),
      LETTER_ID,
      expect.objectContaining({ projectId: SECRET_PROJECT, confidential: true }),
    );
    expect(audience.routingFor).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: SECRET_PROJECT, confidential: true }),
      expect.anything(),
      expect.any(Array),
    );
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      expect.objectContaining({
        letterId: LETTER_ID,
        confidential: true,
        fileIds: ['f-1'],
        audience: [REGISTRAR.id],
      }),
      expect.anything(),
    );
  });

  it('LetterAudienceService.routingFor и LetterVisibilityProvider отсекают исключённого из закрытого проекта', async () => {
    const memberId = '00000000-0000-4000-8000-000000000405';
    const letters = {
      participants: vi.fn(async () => [{ userId: OUTSIDER.id }, { userId: memberId }]),
      visibilityRows: vi.fn(async () => [
        makeRow({ confidential: true, projectId: SECRET_PROJECT }),
      ]),
      participantsOf: vi.fn(async () => [
        { letterId: LETTER_ID, userId: OUTSIDER.id },
        { letterId: LETTER_ID, userId: memberId },
      ]),
    };
    const membership = { holdersOf: vi.fn(async () => []) };
    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([[SECRET_PROJECT, { status: 'active', visibility: 'secret', name: 'Закрытый' }]]),
      ),
      viewScopeFor: vi.fn(async (actor: { id: string }) => ({
        visibleProjectIds: actor.id === memberId ? [SECRET_PROJECT] : [],
        hiddenProjectIds: actor.id === memberId ? [] : [SECRET_PROJECT],
      })),
    };
    const projectChat = {
      roster: vi.fn(async () => ({ managerId: memberId, memberIds: [memberId] })),
    };

    const audienceService = new LetterAudienceService(
      letters as never,
      membership as never,
      projects as never,
      projectChat as never,
    );
    const routing = await audienceService.routingFor(
      makeRow({ confidential: false, projectId: SECRET_PROJECT }),
    );
    expect(routing.realtimeBroadcast).toBeUndefined();
    expect(routing.audience).toEqual([memberId]);

    const visibility = new LetterVisibilityProvider(
      letters as never,
      undefined,
      projects as never,
      projectChat as never,
      membership as never,
    );
    const allowedViewers = await visibility.visibleViewerIdsForLetter(LETTER_ID, [
      OUTSIDER,
      { id: memberId, permissions: [] },
    ]);
    expect([...allowedViewers]).toEqual([memberId]);
    expect([...(await visibility.visibleLetterIds([LETTER_ID], OUTSIDER))]).toEqual([]);
  });
});
