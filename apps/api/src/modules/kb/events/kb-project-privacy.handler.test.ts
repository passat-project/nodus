import { PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { collectDispatcherHandlers } from '../../../core/events/event-dispatcher.config.js';
import { KbProjectPrivacyHandler } from './kb-project-privacy.handler.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const FILE_IDS = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

function makeEvent(payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: PROJECT_EVENTS.UPDATED,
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
  const repo = {
    findFileIdsByProjectId: vi.fn(async () => opts?.fileIds ?? FILE_IDS),
  };
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
  };
  const projects =
    opts?.hasProjects === false
      ? undefined
      : {
          visibilityOf: vi.fn(async () =>
            opts?.visibility === undefined ? 'secret' : opts.visibility,
          ),
        };
  const textPurger =
    opts?.hasPurger === false
      ? undefined
      : {
          purgeByFileIds: vi.fn(async (ids: readonly string[]) => ids.length),
        };

  const handler = new KbProjectPrivacyHandler(
    repo as never,
    logger as never,
    projects as never,
    textPurger as never,
  );
  return { handler, repo, logger, projects, textPurger };
}

/** Юнит-тесты `KbProjectPrivacyHandler` (#1709): регистрация в диспетчере, фильтры и fail-closed очистка кэша текста. */
describe('KbProjectPrivacyHandler (#1709)', () => {
  it('подхватывается collectDispatcherHandlers по static readonly eventTypes = [PROJECT_EVENTS.UPDATED]', () => {
    expect(KbProjectPrivacyHandler.eventTypes).toEqual([PROJECT_EVENTS.UPDATED]);
    const { handler } = makeSetup();
    const { handlers } = collectDispatcherHandlers([{ instance: handler }]);
    const list = handlers.get(PROJECT_EVENTS.UPDATED);
    expect(list).toBeDefined();
    expect(list).toContain(handler);
  });

  it('пропускает событие при отсутствии textPurger, пустом projectId или обновлении посторонних полей', async () => {
    const noPurger = makeSetup({ hasPurger: false });
    await noPurger.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(noPurger.repo.findFileIdsByProjectId).not.toHaveBeenCalled();

    const emptyProject = makeSetup();
    await emptyProject.handler.handle(makeEvent({ projectId: '', fields: ['visibility'] }));
    await emptyProject.handler.handle(makeEvent({ fields: ['visibility'] }));
    expect(emptyProject.projects?.visibilityOf).not.toHaveBeenCalled();
    expect(emptyProject.textPurger?.purgeByFileIds).not.toHaveBeenCalled();

    const unrelatedField = makeSetup();
    await unrelatedField.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['name'] }));
    expect(unrelatedField.projects?.visibilityOf).not.toHaveBeenCalled();
    expect(unrelatedField.textPurger?.purgeByFileIds).not.toHaveBeenCalled();
  });

  it('пропускает очистку, если visibilityOf(projectId) === "open"', async () => {
    const { handler, repo, projects, textPurger } = makeSetup({ visibility: 'open' });
    await handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(projects?.visibilityOf).toHaveBeenCalledWith(PROJECT_ID);
    expect(repo.findFileIdsByProjectId).not.toHaveBeenCalled();
    expect(textPurger?.purgeByFileIds).not.toHaveBeenCalled();
  });

  it('вызывает textPurger.purgeByFileIds при visibility === "secret" и fail-closed при null или отсутствии projects', async () => {
    const secret = makeSetup({ visibility: 'secret' });
    await secret.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(secret.repo.findFileIdsByProjectId).toHaveBeenCalledWith(PROJECT_ID);
    expect(secret.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);
    expect(secret.logger.info).toHaveBeenCalledTimes(1);

    // Fail-closed: visibilityOf вернул null (проект недоступен / удалён)
    const nullVisibility = makeSetup({ visibility: null });
    await nullVisibility.handler.handle(makeEvent({ projectId: PROJECT_ID }));
    expect(nullVisibility.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    // Fail-closed: провайдер projects не подключён
    const noProjects = makeSetup({ hasProjects: false });
    await noProjects.handler.handle(makeEvent({ projectId: PROJECT_ID, visibility: 'secret' }));
    expect(noProjects.textPurger?.purgeByFileIds).toHaveBeenCalledWith(FILE_IDS);

    // Пустой список файлов — textPurger не вызывается
    const noFiles = makeSetup({ visibility: 'secret', fileIds: [] });
    await noFiles.handler.handle(makeEvent({ projectId: PROJECT_ID, fields: ['visibility'] }));
    expect(noFiles.textPurger?.purgeByFileIds).not.toHaveBeenCalled();
  });
});
