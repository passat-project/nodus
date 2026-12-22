import { KB_EVENTS, PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { collectDispatcherHandlers } from '../../../core/events/event-dispatcher.config.js';
import { KbProjectPrivacyHandler } from './kb-project-privacy.handler.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const PAGE_ID = '55555555-5555-4555-8555-555555555555';
const FILE_IDS = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

function makeEvent(
  payload: Record<string, unknown>,
  type: string = PROJECT_EVENTS.UPDATED,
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
  status?: string;
  hasProjects?: boolean;
  hasPurger?: boolean;
  fileIds?: string[];
  pageStatus?: string | null;
  ancestors?: { id: string; status: string; authorId: string }[];
}) {
  const repo = {
    findFileIdsByProjectId: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
    findFileIdsBySpaceId: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
    findFileIdsByPageSubtree: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
    findPageStatusById: vi.fn(async () =>
      opts?.pageStatus === undefined ? 'draft' : opts.pageStatus,
    ),
    findPageAncestorsByIds: vi.fn(async () => new Map([[PAGE_ID, opts?.ancestors ?? []]])),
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
                      status: opts?.status ?? 'active',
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

  const handler = new KbProjectPrivacyHandler(
    repo as never,
    logger as never,
    projects as never,
    textPurger as never,
  );
  return { handler, repo, logger, projects, textPurger };
}

/** Юнит-тесты `KbProjectPrivacyHandler` (#1709): регистрация в диспетчере и очистка кэша текста при переходах в закрытое состояние. */
describe('KbProjectPrivacyHandler (#1709)', () => {
  it('подхватывается collectDispatcherHandlers на PROJECT_EVENTS.UPDATED и событиях приватности БЗ', () => {
    const { handler } = makeSetup();
    const { handlers } = collectDispatcherHandlers([{ instance: handler }]);
    expect(handlers.get(PROJECT_EVENTS.UPDATED)).toContain(handler);
    expect(handlers.get(KB_EVENTS.SPACE_ARCHIVED)).toContain(handler);
    expect(handlers.get(KB_EVENTS.PAGE_ARCHIVED)).toContain(handler);
    expect(handlers.get(KB_EVENTS.PAGE_UPDATED)).toContain(handler);
    expect(handlers.get(KB_EVENTS.PAGE_MOVED)).toContain(handler);
  });

  it('пропускает событие при отсутствии textPurger, пустом projectId или посторонних полях', async () => {
    const noPurger = makeSetup({ hasPurger: false });
    await noPurger.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(noPurger.repo.findFileIdsByProjectId).not.toHaveBeenCalled();

    const emptyProject = makeSetup();
    await emptyProject.handler.handle(makeEvent({ projectId: '', fields: ['visibility'] }));
    expect(emptyProject.projects?.knowledgeStates).not.toHaveBeenCalled();

    const unrelatedField = makeSetup();
    await unrelatedField.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['name'] }));
    expect(unrelatedField.projects?.knowledgeStates).not.toHaveBeenCalled();
  });

  it('пропускает очистку, если проект открытый и активный, и чистит при secret/archived/fail-closed', async () => {
    const open = makeSetup({ visibility: 'open', status: 'active' });
    await open.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(open.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const archived = makeSetup({ visibility: 'open', status: 'archived' });
    await archived.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['status'] }));
    expect(archived.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const secret = makeSetup({ visibility: 'secret' });
    await secret.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(secret.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const nullState = makeSetup({ visibility: null });
    await nullState.handler.handle(makeEvent({ projectId: PROJECT_ID }));
    expect(nullState.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const noProjects = makeSetup({ hasProjects: false });
    await noProjects.handler.handle(makeEvent({ projectId: PROJECT_ID, visibility: 'secret' }));
    expect(noProjects.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);
  });

  it('чистит кэш текста при SPACE_ARCHIVED, PAGE_ARCHIVED, откате PAGE_UPDATED в draft и PAGE_MOVED под draft-предка', async () => {
    const spaceArc = makeSetup();
    await spaceArc.handler.handle(makeEvent({ spaceId: SPACE_ID }, KB_EVENTS.SPACE_ARCHIVED));
    expect(spaceArc.repo.findFileIdsBySpaceId).toHaveBeenCalledWith(SPACE_ID);
    expect(spaceArc.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const pageArc = makeSetup();
    await pageArc.handler.handle(makeEvent({ pageId: PAGE_ID }, KB_EVENTS.PAGE_ARCHIVED));
    expect(pageArc.repo.findFileIdsByPageSubtree).toHaveBeenCalledWith(PAGE_ID);
    expect(pageArc.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const draftUpd = makeSetup({ pageStatus: 'draft' });
    await draftUpd.handler.handle(
      makeEvent(
        { pageId: PAGE_ID, statusChanged: true, previousStatus: 'published' },
        KB_EVENTS.PAGE_UPDATED,
      ),
    );
    expect(draftUpd.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const draftAutoSave = makeSetup({ pageStatus: 'draft' });
    await draftAutoSave.handler.handle(
      makeEvent(
        { pageId: PAGE_ID, statusChanged: false, previousStatus: 'draft' },
        KB_EVENTS.PAGE_UPDATED,
      ),
    );
    expect(draftAutoSave.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const pubUpd = makeSetup({ pageStatus: 'published' });
    await pubUpd.handler.handle(makeEvent({ pageId: PAGE_ID }, KB_EVENTS.PAGE_UPDATED));
    expect(pubUpd.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const movedUnderDraft = makeSetup({
      ancestors: [{ id: 'p-1', status: 'draft', authorId: 'u-1' }],
    });
    await movedUnderDraft.handler.handle(makeEvent({ pageId: PAGE_ID }, KB_EVENTS.PAGE_MOVED));
    expect(movedUnderDraft.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    const movedUnderPub = makeSetup({
      ancestors: [{ id: 'p-1', status: 'published', authorId: 'u-1' }],
    });
    await movedUnderPub.handler.handle(makeEvent({ pageId: PAGE_ID }, KB_EVENTS.PAGE_MOVED));
    expect(movedUnderPub.textPurger?.purgeByFileIds).not.toHaveBeenCalled();
  });
});
