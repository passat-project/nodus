import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KB_EVENTS } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import { computeKbContentSha } from './kb-content.utils.js';
import type { LoadedGuideBundle } from './kb-guide-loader.js';
import type { ExistingGuidePageRow, KbGuideSyncRepository } from './kb-guide-sync.repository.js';
import { KbGuideSyncService } from './kb-guide-sync.service.js';

/**
 * Тесты загрузчика `docs/guide/` и автосинхронизации системного руководства (#1209).
 */

const SPACE_ID = '00000000-0000-4000-8000-00000000b001';
const FOLDER_ID = '00000000-0000-4000-8000-00000000b101';
const PAGE_ID = '00000000-0000-4000-8000-00000000b102';
const OLD_PAGE_ID = '00000000-0000-4000-8000-00000000b999';
const ACTOR_ID = '00000000-0000-4000-8000-000000000001';

/** Минимальный валидный пакет руководства для unit-тестов сервиса. */
function makeBundle(overrides?: Partial<LoadedGuideBundle>): LoadedGuideBundle {
  return {
    space: {
      id: SPACE_ID,
      slug: 'rukovodstvo-po-nodus',
      name: 'Руководство по Nodus',
      description: 'Системное руководство',
      icon: 'book-open',
      tone: 1,
    },
    nodes: [
      {
        id: FOLDER_ID,
        parentId: null,
        kind: 'folder',
        title: 'Начало работы',
        sortOrder: 0,
        isPinned: false,
        contentMarkdown: '',
      },
      {
        id: PAGE_ID,
        parentId: FOLDER_ID,
        kind: 'page',
        title: 'Добро пожаловать',
        sortOrder: 0,
        isPinned: true,
        contentMarkdown: '## Привет\n\nТекст руководства.',
      },
    ],
    ...overrides,
  };
}

/** Собирает сервис автосинка с моками транзакции, репозитория и EventBus. */
function createSyncHarness(
  options: {
    actorId?: string | null;
    existing?: ExistingGuidePageRow[];
  } = {},
) {
  const tx = {} as TransactionClient;
  const txRunner = {
    run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
  } as unknown as TransactionRunner;
  const repo: KbGuideSyncRepository = {
    lockSync: vi.fn().mockResolvedValue(undefined),
    findSystemAuthorId: vi
      .fn()
      .mockResolvedValue(options.actorId === undefined ? ACTOR_ID : options.actorId),
    upsertSystemSpace: vi.fn().mockResolvedValue(undefined),
    findSpacePages: vi.fn().mockResolvedValue(options.existing ?? []),
    createPage: vi.fn().mockResolvedValue(undefined),
    updatePage: vi.fn().mockResolvedValue(undefined),
    archivePage: vi.fn().mockResolvedValue(undefined),
  } as unknown as KbGuideSyncRepository;
  const eventBus = {
    emit: vi.fn().mockResolvedValue(undefined),
  } as unknown as EventBus;
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };

  const service = new KbGuideSyncService(txRunner, repo, eventBus, logger as never);
  return { service, repo, eventBus, txRunner, logger };
}

describe('KbGuideSyncService: идемпотентный автосинк руководства (#1209)', () => {
  it('создаёт отсутствующие узлы и публикует kb.page.created только для статей', async () => {
    const { service, repo, eventBus } = createSyncHarness({ existing: [] });
    const summary = await service.syncBundle(makeBundle());

    expect(summary).toEqual({
      skipped: false,
      created: 2,
      updated: 0,
      archived: 0,
      unchanged: 0,
    });
    expect(repo.lockSync).toHaveBeenCalledTimes(1);
    expect(repo.upsertSystemSpace).toHaveBeenCalledTimes(1);
    expect(repo.createPage).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_CREATED,
      {
        pageId: PAGE_ID,
        spaceId: SPACE_ID,
        affectedPageIds: [PAGE_ID],
        realtimeBroadcast: true,
      },
      { actorId: ACTOR_ID, aggregateType: 'kb_page', aggregateId: PAGE_ID },
    );
  });

  it('при неизменённых contentSha и метаданных ничего не пишет и не эмитит событий', async () => {
    const bundle = makeBundle();
    const existing: ExistingGuidePageRow[] = bundle.nodes.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      kind: node.kind,
      title: node.title,
      contentSha: computeKbContentSha(node.title, node.contentMarkdown),
      status: 'published',
      sortOrder: node.sortOrder,
      isPinned: node.isPinned,
      version: 1,
    }));
    const { service, repo, eventBus } = createSyncHarness({ existing });

    const summary = await service.syncBundle(bundle);

    expect(summary).toEqual({
      skipped: false,
      created: 0,
      updated: 0,
      archived: 0,
      unchanged: 2,
    });
    expect(repo.createPage).not.toHaveBeenCalled();
    expect(repo.updatePage).not.toHaveBeenCalled();
    expect(repo.archivePage).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('обновляет изменившуюся статью с новой ревизией, архивирует удалённую и эмитит события', async () => {
    const bundle = makeBundle();
    const existing: ExistingGuidePageRow[] = [
      {
        id: FOLDER_ID,
        parentId: null,
        kind: 'folder',
        title: 'Начало работы',
        contentSha: computeKbContentSha('Начало работы', ''),
        status: 'published',
        sortOrder: 0,
        isPinned: false,
        version: 1,
      },
      {
        id: PAGE_ID,
        parentId: FOLDER_ID,
        kind: 'page',
        title: 'Добро пожаловать',
        contentSha: computeKbContentSha('Добро пожаловать', 'Старый текст'),
        status: 'published',
        sortOrder: 0,
        isPinned: true,
        version: 2,
      },
      {
        id: OLD_PAGE_ID,
        parentId: FOLDER_ID,
        kind: 'page',
        title: 'Устаревшая статья',
        contentSha: computeKbContentSha('Устаревшая статья', 'Удалить'),
        status: 'published',
        sortOrder: 5,
        isPinned: false,
        version: 1,
      },
    ];
    const { service, repo, eventBus } = createSyncHarness({ existing });

    const summary = await service.syncBundle(bundle);

    expect(summary).toEqual({
      skipped: false,
      created: 0,
      updated: 1,
      archived: 1,
      unchanged: 1,
    });
    expect(repo.updatePage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: PAGE_ID,
        nextVersion: 3,
        recordRevision: true,
      }),
    );
    expect(repo.archivePage).toHaveBeenCalledWith(
      expect.anything(),
      OLD_PAGE_ID,
      ACTOR_ID,
      expect.any(Date),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_UPDATED,
      {
        pageId: PAGE_ID,
        spaceId: SPACE_ID,
        affectedPageIds: [PAGE_ID],
        realtimeBroadcast: true,
      },
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_ARCHIVED,
      {
        pageId: OLD_PAGE_ID,
        spaceId: SPACE_ID,
        affectedPageIds: [OLD_PAGE_ID],
        realtimeBroadcast: true,
      },
      expect.anything(),
    );
  });

  it('безопасно пропускает синк при пустой таблице пользователей', async () => {
    const { service, repo } = createSyncHarness({ actorId: null });
    const summary = await service.syncBundle(makeBundle());

    expect(summary).toMatchObject({ skipped: true, reason: 'no_active_users' });
    expect(repo.upsertSystemSpace).not.toHaveBeenCalled();
  });

  it('возвращает skipped при несуществующем каталоге руководства', async () => {
    const { service } = createSyncHarness();
    const summary = await service.syncFromDisk(join(tmpdir(), 'non-existent-nodus-guide-dir'));

    expect(summary).toMatchObject({ skipped: true, reason: 'guide_dir_not_found' });
  });
});
