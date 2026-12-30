import { CORRESPONDENCE_EVENTS, PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { collectDispatcherHandlers } from '../../../core/events/event-dispatcher.config.js';
import { LetterProjectPrivacyHandler } from './letter-project-privacy.handler.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const LETTER_ID = '22222222-2222-4222-8222-222222222222';
const FILE_IDS = ['33333333-3333-4333-8333-333333333333'];

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type,
    actorId: '00000000-0000-4000-8000-000000000002',
    occurredAt: new Date('2026-12-21T10:00:00.000Z').toISOString(),
    payload,
  } as unknown as DomainEvent<Record<string, unknown>>;
}

function makeSetup(opts?: {
  visibility?: 'open' | 'secret' | null;
  hasProjects?: boolean;
  hasPurger?: boolean;
  fileIds?: string[];
}) {
  const attachments = {
    findFileIdsByProjectId: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
    findFileIdsByLetterId: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
  };
  const logger = { setContext: vi.fn(), info: vi.fn() };
  const projects =
    opts?.hasProjects === false
      ? undefined
      : {
          knowledgeStates: vi.fn(async () =>
            opts?.visibility === null
              ? new Map()
              : new Map([
                  [
                    PROJECT_ID,
                    {
                      status: 'active',
                      visibility: opts?.visibility ?? 'secret',
                      name: 'Проект',
                    },
                  ],
                ]),
          ),
        };
  const textPurger =
    opts?.hasPurger === false
      ? undefined
      : { purgeByFileIds: vi.fn(async (ids: readonly string[]) => ids.length) };
  const handler = new LetterProjectPrivacyHandler(
    attachments as never,
    logger as never,
    projects as never,
    textPurger as never,
  );
  return { handler, attachments, logger, projects, textPurger };
}

/** Юнит-тесты `LetterProjectPrivacyHandler` (#1709): очистка кэша текста вложений писем при смене приватности проекта. */
describe('LetterProjectPrivacyHandler (#1709)', () => {
  it('регистрируется в EventDispatcher на PROJECT_EVENTS.UPDATED и CORRESPONDENCE_EVENTS.LETTER_UPDATED', () => {
    const { handler } = makeSetup();
    const { handlers } = collectDispatcherHandlers([{ instance: handler }]);
    expect(handlers.get(PROJECT_EVENTS.UPDATED)).toContain(handler);
    expect(handlers.get(CORRESPONDENCE_EVENTS.LETTER_UPDATED)).toContain(handler);
    expect(handlers.get(CORRESPONDENCE_EVENTS.LETTER_REGISTERED)).toContain(handler);
  });

  it('чистит кэш текста вложений писем при переводе проекта в secret (и fail-closed при отсутствии проекта)', async () => {
    const secret = makeSetup({ visibility: 'secret' });
    await secret.handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );
    expect(secret.attachments.findFileIdsByProjectId).toHaveBeenCalledWith(PROJECT_ID);
    expect(secret.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const open = makeSetup({ visibility: 'open' });
    await open.handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );
    expect(open.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const failClosed = makeSetup({ visibility: null });
    await failClosed.handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );
    expect(failClosed.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);
  });

  it('чистит кэш текста вложений при переносе письма в секретный проект (из payload и fallback из БД)', async () => {
    const withPayload = makeSetup({ visibility: 'secret' });
    await withPayload.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_ID,
        changes: [{ field: 'projectId', from: null, to: PROJECT_ID }],
        fileIds: FILE_IDS,
      }),
    );
    expect(withPayload.attachments.findFileIdsByLetterId).not.toHaveBeenCalled();
    expect(withPayload.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const fromDb = makeSetup({ visibility: 'secret' });
    await fromDb.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_ID,
        changes: [{ field: 'projectId', from: null, to: PROJECT_ID }],
      }),
    );
    expect(fromDb.attachments.findFileIdsByLetterId).toHaveBeenCalledWith(LETTER_ID);
    expect(fromDb.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const toOpen = makeSetup({ visibility: 'open' });
    await toOpen.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_ID,
        changes: [{ field: 'projectId', from: null, to: PROJECT_ID }],
      }),
    );
    expect(toOpen.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const regSecret = makeSetup({ visibility: 'secret' });
    await regSecret.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, {
        letterId: LETTER_ID,
        projectId: PROJECT_ID,
      }),
    );
    expect(regSecret.attachments.findFileIdsByLetterId).toHaveBeenCalledWith(LETTER_ID);
    expect(regSecret.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);
  });

  it('при переводе проекта в secret автоматически переводит привязанные письма в confidential и эмитит LETTER_UPDATED (#2038)', async () => {
    const attachments = {
      findFileIdsByProjectId: vi.fn(async () => FILE_IDS),
      findFileIdsByLetterId: vi.fn(async () => FILE_IDS),
      findNonConfidentialLetterIdsByProjectId: vi.fn(async () => [LETTER_ID]),
    };
    const logger = { setContext: vi.fn(), info: vi.fn() };
    const projects = {
      knowledgeStates: vi.fn(
        async () => new Map([[PROJECT_ID, { status: 'active', visibility: 'secret', name: 'П' }]]),
      ),
    };
    const textPurger = { purgeByFileIds: vi.fn(async (ids: readonly string[]) => ids.length) };
    const row = {
      id: LETTER_ID,
      projectId: PROJECT_ID,
      confidential: false,
      deletedAt: null,
      registeredAt: new Date('2026-12-20T10:00:00.000Z'),
    };
    const letters = {
      findNonConfidentialByProjectId: vi.fn(async () => [row]),
      lock: vi.fn(async () => undefined),
      findDetailById: vi.fn(async () => row),
      update: vi.fn(async () => undefined),
      fileIds: vi.fn(async () => FILE_IDS),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const audience = { routingFor: vi.fn(async () => ({ audience: ['u1'] })) };

    const handler = new LetterProjectPrivacyHandler(
      attachments as never,
      logger as never,
      projects as never,
      textPurger as never,
      letters as never,
      txRunner as never,
      eventBus as never,
      audience as never,
    );

    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );

    expect(letters.update).toHaveBeenCalledWith(expect.anything(), LETTER_ID, {
      confidential: true,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      expect.objectContaining({
        letterId: LETTER_ID,
        confidential: true,
        fileIds: FILE_IDS,
        audience: ['u1'],
      }),
      expect.objectContaining({ aggregateId: LETTER_ID }),
    );
    expect(textPurger.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);
  });

  it('при переводе проекта с > 25 письмами обрабатывает их отдельными keyset-батчами (#2038)', async () => {
    const batch1 = Array.from(
      { length: 25 },
      (_, idx) => `22222222-2222-4222-8222-${String(idx + 1).padStart(12, '0')}`,
    );
    const batch2 = ['22222222-2222-4222-8222-000000000099'];
    const findNonConfidentialLetterIdsByProjectId = vi
      .fn()
      .mockResolvedValueOnce(batch1)
      .mockResolvedValueOnce(batch2);
    const attachments = {
      findFileIdsByProjectId: vi.fn(async () => []),
      findFileIdsByLetterId: vi.fn(async () => []),
      findNonConfidentialLetterIdsByProjectId,
    };
    const logger = { setContext: vi.fn(), info: vi.fn() };
    const projects = {
      knowledgeStates: vi.fn(
        async () => new Map([[PROJECT_ID, { status: 'active', visibility: 'secret', name: 'П' }]]),
      ),
    };
    const letters = {
      lock: vi.fn(async () => undefined),
      findDetailById: vi.fn(async (id: string) => ({
        id,
        projectId: PROJECT_ID,
        confidential: false,
        deletedAt: null,
        registeredAt: new Date('2026-12-20T10:00:00.000Z'),
      })),
      update: vi.fn(async () => undefined),
      fileIds: vi.fn(async () => []),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };

    const handler = new LetterProjectPrivacyHandler(
      attachments as never,
      logger as never,
      projects as never,
      undefined,
      letters as never,
      txRunner as never,
      eventBus as never,
    );

    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );

    expect(txRunner.run).toHaveBeenCalledTimes(2);
    expect(findNonConfidentialLetterIdsByProjectId).toHaveBeenNthCalledWith(1, PROJECT_ID, {
      afterId: undefined,
      take: 25,
    });
    expect(findNonConfidentialLetterIdsByProjectId).toHaveBeenNthCalledWith(2, PROJECT_ID, {
      afterId: batch1[batch1.length - 1],
      take: 25,
    });
    expect(letters.update).toHaveBeenCalledTimes(26);
  });
});
