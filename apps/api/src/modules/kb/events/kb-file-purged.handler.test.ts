import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS, KB_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import { collectDispatcherHandlers } from '../../../core/events/event-dispatcher.config.js';
import { KbFilePurgedHandler } from './kb-file-purged.handler.js';

/** Создаёт доменное событие физического удаления файлов. */
function makePurgedEvent(payload?: Record<string, unknown>): DomainEvent {
  return { type: FILE_EVENTS.PURGED, payload } as DomainEvent;
}

/** Собирает KbFilePurgedHandler с моками транзакционного раннера и шины событий. */
function buildHandler(
  links: Array<{ pageId: string; page: { spaceId: string; status: string } }> = [],
) {
  const tx = {
    kbPageFile: {
      findMany: vi.fn(async () => links),
      deleteMany: vi.fn(async () => ({ count: links.length })),
    },
  };
  const txRunner = {
    run: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const eventBus = {
    emit: vi.fn(async () => undefined),
  };
  const handler = new KbFilePurgedHandler(
    txRunner as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
  );
  return { handler, tx, txRunner, eventBus };
}

describe('KbFilePurgedHandler', () => {
  it('подписан строго на FILE_EVENTS.PURGED и регистрируется в EventDispatcher', () => {
    const { handler } = buildHandler();
    expect(handler.name).toBe('kb.file-purged');
    expect(KbFilePurgedHandler.eventTypes).toEqual([FILE_EVENTS.PURGED]);
    const { handlers } = collectDispatcherHandlers([{ instance: handler as never }]);
    expect(handlers.get(FILE_EVENTS.PURGED)).toContain(handler);
  });

  it('игнорирует пустой или некорректный список fileIds без открытия транзакции', async () => {
    const { handler, txRunner } = buildHandler();
    await handler.handle(makePurgedEvent(undefined));
    await handler.handle(makePurgedEvent({ fileIds: [] }));
    await handler.handle(makePurgedEvent({ fileIds: ['', null as unknown as string] }));
    expect(txRunner.run).not.toHaveBeenCalled();
  });

  it('ничего не удаляет и не публикует события, если связанных статей БЗ нет', async () => {
    const { handler, tx, eventBus } = buildHandler([]);
    await handler.handle(makePurgedEvent({ fileIds: ['f-1', '', 'f-2'] }));
    expect(tx.kbPageFile.findMany).toHaveBeenCalledWith({
      where: { fileId: { in: ['f-1', 'f-2'] } },
      select: { pageId: true, page: { select: { spaceId: true, status: true } } },
    });
    expect(tx.kbPageFile.deleteMany).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('удаляет связи kb_page_files и публикует kb.page.updated только по опубликованным статьям с группировкой по spaceId', async () => {
    const { handler, tx, eventBus } = buildHandler([
      { pageId: 'page-1', page: { spaceId: 'space-a', status: 'published' } },
      { pageId: 'page-1', page: { spaceId: 'space-a', status: 'published' } },
      { pageId: 'page-2', page: { spaceId: 'space-a', status: 'published' } },
      { pageId: 'page-3', page: { spaceId: 'space-b', status: 'draft' } },
      { pageId: 'page-4', page: { spaceId: 'space-c', status: 'published' } },
    ]);

    await handler.handle(makePurgedEvent({ fileIds: ['f-1'], actorId: 'user-1' }));

    expect(tx.kbPageFile.deleteMany).toHaveBeenCalledWith({
      where: { fileId: { in: ['f-1'] } },
    });
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      1,
      tx,
      KB_EVENTS.PAGE_UPDATED,
      { pageId: 'page-1', spaceId: 'space-a', affectedPageIds: ['page-1', 'page-2'] },
      { actorId: 'user-1', aggregateType: 'kb_page', aggregateId: 'page-1' },
    );
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      2,
      tx,
      KB_EVENTS.PAGE_UPDATED,
      { pageId: 'page-4', spaceId: 'space-c', affectedPageIds: ['page-4'] },
      { actorId: 'user-1', aggregateType: 'kb_page', aggregateId: 'page-4' },
    );
  });

  it('удаляет связи черновиков без публикации событий и подставляет actorId: null при отсутствии актора', async () => {
    const draftOnly = buildHandler([
      { pageId: 'page-draft', page: { spaceId: 'space-a', status: 'draft' } },
    ]);
    await draftOnly.handler.handle(makePurgedEvent({ fileIds: ['f-10'] }));
    expect(draftOnly.tx.kbPageFile.deleteMany).toHaveBeenCalledTimes(1);
    expect(draftOnly.eventBus.emit).not.toHaveBeenCalled();

    const published = buildHandler([
      { pageId: 'page-pub', page: { spaceId: 'space-a', status: 'published' } },
    ]);
    await published.handler.handle(makePurgedEvent({ fileIds: ['f-11'] }));
    expect(published.eventBus.emit).toHaveBeenCalledWith(
      published.tx,
      KB_EVENTS.PAGE_UPDATED,
      { pageId: 'page-pub', spaceId: 'space-a', affectedPageIds: ['page-pub'] },
      { actorId: null, aggregateType: 'kb_page', aggregateId: 'page-pub' },
    );
  });
});
