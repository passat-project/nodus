import { describe, expect, it, vi } from 'vitest';

import {
  assertProjectConversationAccess,
  assertProjectConversationsAccess,
  canViewProjectConversation,
} from './project-conversation-access.helper.js';

const ACTOR = { id: 'u1', permissions: [] as readonly string[] };
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const CONV_ID = '22222222-2222-4222-8222-222222222222';

/** Тесты синхронной проверки доступа к проектным беседам (#2038). */
describe('project-conversation-access.helper (#2038)', () => {
  it.each(['project_chat', 'project_channel', 'project_node'] as const)(
    'отклоняет 404 для %s при отказе projectChat.canView (закрывает окно гонки outbox)',
    async (type) => {
      const conversations = {
        findTypeAndPermissions: vi.fn(async () => ({ type, projectId: PROJECT_ID })),
      };
      const projectChat = { canView: vi.fn(async () => false) };

      expect(
        await canViewProjectConversation(conversations as never, projectChat, CONV_ID, ACTOR),
      ).toBe(false);
      await expect(
        assertProjectConversationAccess(conversations as never, projectChat, CONV_ID, ACTOR),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(projectChat.canView).toHaveBeenCalledWith(PROJECT_ID, ACTOR);
    },
  );

  it('пропускает проектную беседу, когда projectChat.canView возвращает true', async () => {
    const conversations = {
      findTypeAndPermissions: vi.fn(async () => ({ type: 'project_chat', projectId: PROJECT_ID })),
    };
    const projectChat = { canView: vi.fn(async () => true) };

    await expect(
      assertProjectConversationAccess(conversations as never, projectChat, CONV_ID, ACTOR),
    ).resolves.toBeUndefined();
  });

  it('не вызывает projectChat.canView для личных, групповых и задачных бесед', async () => {
    const conversations = {
      findTypeAndPermissions: vi.fn(async () => ({ type: 'direct', projectId: null })),
    };
    const projectChat = { canView: vi.fn(async () => false) };

    expect(
      await canViewProjectConversation(conversations as never, projectChat, CONV_ID, ACTOR),
    ).toBe(true);
    expect(projectChat.canView).not.toHaveBeenCalled();
  });

  it('действует fail-closed для проектной беседы без порта projectChat и проверяет пачку бесед', async () => {
    const conversations = {
      findTypeAndPermissions: vi.fn(async () => ({
        type: 'project_chat',
        projectId: PROJECT_ID,
      })),
    };
    expect(
      await canViewProjectConversation(conversations as never, undefined, CONV_ID, ACTOR),
    ).toBe(false);
    await expect(
      assertProjectConversationsAccess(conversations as never, undefined, [CONV_ID], ACTOR),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
