import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, NO_PROJECT_SPACE_ID } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { ProjectSpaceService } from './project-space.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const PROJ_A = '00000000-0000-4000-8000-000000000011';
const PROJ_B = '00000000-0000-4000-8000-000000000012';

describe('ProjectSpaceService — приоритеты, «Другие задачи и письма» и мьют (#1510, #1761)', () => {
  it('держит «Другие задачи и письма» первым сверху и сортирует остальные проекты по pinned → urgent → important → normal → время', async () => {
    const repo = {
      projectListAggregates: vi.fn().mockResolvedValue(
        new Map([
          [
            PROJ_A,
            {
              projectId: PROJ_A,
              pinned: false,
              muted: false,
              hasLetters: false,
              unread: { urgent: 0, important: 0, normal: 2, quiet: 0 },
              lastActivityAt: new Date('2026-12-14T12:00:00Z'),
            },
          ],
          [
            PROJ_B,
            {
              projectId: PROJ_B,
              pinned: false,
              muted: false,
              hasLetters: true,
              unread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
              lastActivityAt: new Date('2026-12-14T08:00:00Z'),
            },
          ],
        ]),
      ),
      projectLastPreviews: vi.fn().mockResolvedValue(new Map()),
    };
    const entitiesRepo = {
      noProjectAggregate: vi.fn().mockResolvedValue({
        unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        lastActivityAt: new Date('2026-12-14T07:00:00Z'),
        hasOpenOrUnread: true,
        hasAny: true,
        hasLetters: false,
        lastPreview: null,
      }),
    };
    const projects = {
      userProjectStates: vi.fn().mockResolvedValue([
        {
          id: PROJ_A,
          name: 'Проект А',
          code: 'П-1',
          color: 'blue',
          closed: false,
          hasFolders: false,
          membersCount: 4,
        },
        {
          id: PROJ_B,
          name: 'Проект Б',
          code: 'П-2',
          color: 'green',
          closed: false,
          hasFolders: true,
          membersCount: 9,
        },
      ]),
    };

    const service = new ProjectSpaceService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      projects as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      undefined,
      undefined,
      entitiesRepo as never,
    );

    const res = await service.listProjects(
      { id: USER_ID, permissions: [] },
      { limit: 20, includeClosed: false, unreadOnly: false },
    );
    // Ожидаем порядок: «Другие задачи и письма» (всегда закреплён #1) → Проект Б (important) → Проект А (normal).
    expect(res.items.map((i) => i.id)).toEqual([NO_PROJECT_SPACE_ID, PROJ_B, PROJ_A]);
    expect(res.items[0]?.virtual).toBe('no_project');
    expect(res.items[0]?.pinned).toBe(true);
    expect(res.items[0]?.name).toBe('Другие задачи и письма');
    expect(res.items[1]?.hasLetters).toBe(true);
    expect(res.items[1]?.membersCount).toBe(9);
  });

  it('patchProject эмитит USER_STATE_CHANGED в транзакции', async () => {
    const emit = vi.fn().mockResolvedValue(undefined);
    const repo = {
      setProjectPinMute: vi.fn().mockResolvedValue({ pinned: false, muted: true }),
    };
    const projects = {
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [] }),
    };
    const txRunner = { run: vi.fn((fn: (tx: string) => unknown) => fn('tx-1')) };

    const service = new ProjectSpaceService(
      repo as never,
      {} as never,
      { syncAll: vi.fn().mockResolvedValue(undefined) } as never,
      txRunner as never,
      projects as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      { emit } as never,
    );

    const res = await service.patchProject({ id: USER_ID, permissions: [] }, PROJ_A, {
      muted: true,
    });
    expect(res).toEqual({ pinned: false, muted: true });
    expect(emit).toHaveBeenCalledWith(
      'tx-1',
      CHAT_EVENTS.USER_STATE_CHANGED,
      { userId: USER_ID, projectId: PROJ_A },
      { actorId: USER_ID, aggregateType: 'project', aggregateId: PROJ_A },
    );
  });

  it('показывает «Другие задачи и письма» при совпадении поиска, если есть только завершённые беседы (hasAny), и передаёт hiddenProjectIds', async () => {
    const noProjectAggregate = vi.fn().mockResolvedValue({
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      lastActivityAt: null,
      hasOpenOrUnread: false,
      hasAny: true,
      hasLetters: false,
      lastPreview: null,
    });
    const service = new ProjectSpaceService(
      {
        projectListAggregates: vi.fn().mockResolvedValue(new Map()),
        projectLastPreviews: vi.fn().mockResolvedValue(new Map()),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      { userProjectStates: vi.fn().mockResolvedValue([]) } as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      undefined,
      undefined,
      { noProjectAggregate } as never,
      undefined,
      {
        viewScopeFor: vi.fn().mockResolvedValue({
          visibleProjectIds: [],
          hiddenProjectIds: ['00000000-0000-4000-8000-000000000099'],
        }),
      } as never,
    );

    const res = await service.listProjects(
      { id: USER_ID, permissions: [] },
      { limit: 20, search: 'Другие задачи', includeClosed: false, unreadOnly: false },
    );
    expect(res.items.map((i) => i.id)).toEqual([NO_PROJECT_SPACE_ID]);
    expect(noProjectAggregate).toHaveBeenCalledWith(
      USER_ID,
      [],
      ['00000000-0000-4000-8000-000000000099'],
    );
  });

  it('listProjects (#1807): автосмена раскладки для списка проектов и детерминированная пагинация', async () => {
    const PROJ_C = '00000000-0000-4000-8000-000000000013';
    const service = new ProjectSpaceService(
      {
        projectListAggregates: vi.fn().mockResolvedValue(new Map()),
        projectLastPreviews: vi.fn().mockResolvedValue(new Map()),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {
        userProjectStates: vi.fn().mockResolvedValue([
          {
            id: PROJ_A,
            name: 'Проект А',
            code: 'П-1',
            color: 'blue',
            closed: false,
            hasFolders: false,
          },
          {
            id: PROJ_B,
            name: 'Проект Б',
            code: 'П-2',
            color: 'green',
            closed: false,
            hasFolders: false,
          },
          {
            id: PROJ_C,
            name: 'Другой объект',
            code: 'Д-3',
            color: 'amber',
            closed: false,
            hasFolders: false,
          },
        ]),
      } as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
    );

    // Обычный прямой поиск не подмешивает посторонние записи.
    const direct = await service.listProjects(
      { id: USER_ID, permissions: [] },
      { limit: 10, search: 'Проект А', includeClosed: false, unreadOnly: false },
    );
    expect(direct.items.map((i) => i.id)).toEqual([PROJ_A]);

    // Поиск в ошибочной раскладке ('Ghjtrn' → 'Проект') находит оба проекта и детерминированно режется курсором.
    const page1 = await service.listProjects(
      { id: USER_ID, permissions: [] },
      { limit: 1, search: 'Ghjtrn', includeClosed: false, unreadOnly: false },
    );
    expect(page1.items.map((i) => i.id)).toEqual([PROJ_A]);
    expect(page1.nextCursor).toBe(encodeCursor({ offset: 1 }));

    const page2 = await service.listProjects(
      { id: USER_ID, permissions: [] },
      {
        limit: 1,
        cursor: page1.nextCursor!,
        search: 'Ghjtrn',
        includeClosed: false,
        unreadOnly: false,
      },
    );
    expect(page2.items.map((i) => i.id)).toEqual([PROJ_B]);
    expect(page2.nextCursor).toBeNull();
  });
});
