import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ProjectVaultService } from './project-vault.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const PROJ_ID = '00000000-0000-4000-8000-000000000022';
const CONV_CHAT = '00000000-0000-4000-8000-000000000101';
const MSG_ID = '00000000-0000-4000-8000-000000000201';

function scopeRow(
  overrides: Partial<{
    id: string;
    type: string;
    task_id: string | null;
    letter_id: string | null;
    node_id: string | null;
    is_member: boolean;
    image_count: number;
    video_count: number;
    audio_count: number;
    document_count: number;
    link_count: number;
  }> = {},
) {
  return {
    id: CONV_CHAT,
    type: 'project_chat',
    task_id: null,
    letter_id: null,
    node_id: null,
    is_member: true,
    image_count: 0,
    video_count: 0,
    audio_count: 0,
    document_count: 0,
    link_count: 0,
    ...overrides,
  };
}

describe('ProjectVaultService — агрегированная витрина «О проекте» (#1510)', () => {
  it('возвращает 404 без оракула для не-участника проекта', async () => {
    const projects = {
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: 'other', memberIds: [] }),
    };
    const service = new ProjectVaultService(
      {} as never,
      {} as never,
      {} as never,
      projects as never,
      {} as never,
    );

    await expect(service.counts({ id: USER_ID, permissions: [] }, PROJ_ID)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('агрегирует счётчики из непустых бесед и добавляет sourceLabel к ссылкам', async () => {
    const repo = {
      findNonEmptyConversations: vi
        .fn()
        .mockResolvedValue([
          scopeRow({ image_count: 2, audio_count: 1, document_count: 3, link_count: 1 }),
        ]),
      listLinks: vi.fn().mockResolvedValue([
        {
          conversationId: CONV_CHAT,
          messageId: MSG_ID,
          threadRootId: null,
          position: 0,
          url: 'https://nodus.by',
          authorId: USER_ID,
          messageCreatedAt: new Date('2026-12-14T10:00:00Z'),
        },
      ]),
    };
    const projects = {
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [] }),
    };
    const service = new ProjectVaultService(
      repo as never,
      {} as never,
      { previewsForUrls: vi.fn().mockResolvedValue(new Map()) } as never,
      projects as never,
      {
        findRefs: vi
          .fn()
          .mockResolvedValue([{ id: USER_ID, displayName: 'Иван Петров', avatarUrl: null }]),
      } as never,
    );

    const page = await service.list({ id: USER_ID, permissions: [] }, PROJ_ID, {
      type: 'link',
      limit: 20,
    });
    expect(page.counts).toEqual({ image: 2, video: 0, audio: 1, document: 3, link: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.sourceLabel).toBe('Общий чат');
  });

  it('применяет двойной предикат видимости даже при is_member=true и передаёт onlyIds в порты', async () => {
    const convVisibleTask = '00000000-0000-4000-8000-000000000104';
    const convDeletedTask = '00000000-0000-4000-8000-000000000106';
    const convConfTaskNonMember = '00000000-0000-4000-8000-000000000107';
    const convLetter = '00000000-0000-4000-8000-000000000105';
    const repo = {
      findNonEmptyConversations: vi.fn().mockResolvedValue([
        scopeRow({
          id: convVisibleTask,
          type: 'task',
          task_id: 't-ok',
          is_member: true,
          image_count: 2,
        }),
        scopeRow({
          id: convDeletedTask,
          type: 'task',
          task_id: 't-del',
          is_member: true,
          image_count: 5,
        }),
        scopeRow({
          id: convConfTaskNonMember,
          type: 'task',
          task_id: 't-conf',
          is_member: false,
          image_count: 3,
        }),
        scopeRow({
          id: convLetter,
          type: 'letter',
          letter_id: 'l-ok',
          is_member: false,
          document_count: 1,
        }),
      ]),
    };
    const visibleTasks = vi.fn().mockResolvedValue(['t-ok', 't-conf']);
    const visibleLetters = vi.fn().mockResolvedValue(['l-ok']);
    const service = new ProjectVaultService(
      repo as never,
      {} as never,
      {} as never,
      {
        canView: vi.fn().mockResolvedValue(true),
        roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [] }),
      } as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      {
        visibleTaskIdsInProject: visibleTasks,
        confidentialTaskIds: vi.fn().mockResolvedValue(new Set(['t-conf'])),
      } as never,
      {
        visibleLetterIdsInProject: visibleLetters,
        textDeniedLetterIds: vi.fn().mockResolvedValue(new Set()),
      } as never,
    );

    const counts = await service.counts({ id: USER_ID, permissions: [] }, PROJ_ID);
    // Учтены только t-ok (2 картинки) и l-ok (1 документ); t-del (невидима) и t-conf (чужая конф.) отброшены.
    expect(counts).toEqual({ image: 2, video: 0, audio: 0, document: 1, link: 0 });
    expect(visibleTasks).toHaveBeenCalledWith({ id: USER_ID, permissions: [] }, PROJ_ID, [
      't-ok',
      't-del',
      't-conf',
    ]);
    expect(visibleLetters).toHaveBeenCalledWith({ id: USER_ID, permissions: [] }, PROJ_ID, [
      'l-ok',
    ]);
  });
});
