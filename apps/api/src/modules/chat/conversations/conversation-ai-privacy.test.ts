import { describe, expect, it, vi } from 'vitest';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { assertConversationVisibleForAi } from './conversation-ai-privacy.js';
import { executeListConversations } from './conversations-list.helper.js';

/** Тест скрытия конфиденциальных бесед в облачном контуре ИИ-ассистента. */
describe('assertConversationVisibleForAi', () => {
  it('скрывает конфиденциальную беседу в облачном режиме (404) и пропускает вне облачного режима', async () => {
    const repo = {
      findLetterId: vi.fn(async () => 'letter-1'),
      findTaskId: vi.fn(async () => null),
      findTypeAndPermissions: vi.fn(async () => ({ type: 'letter', projectId: null })),
    };
    const letterChat = {
      textDeniedLetterIds: vi.fn(async () => new Set(['letter-1'])),
      findParticipantIds: vi.fn(async () => []),
      findLetterMeta: vi.fn(async () => null),
    };

    await expect(
      assertConversationVisibleForAi(repo as never, 'conv-1', { letterChat: letterChat as never }),
    ).resolves.toBeUndefined();

    await expect(
      AiPrivacyContext.run(true, () =>
        assertConversationVisibleForAi(repo as never, 'conv-1', {
          letterChat: letterChat as never,
        }),
      ),
    ).rejects.toMatchObject({ code: expect.stringContaining('NOT_FOUND') });
  });

  it('executeListConversations постранично фильтрует конфиденциальные задачи и письма в облачном ИИ', async () => {
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: 'task',
      task_id: null,
      letter_id: null,
      project_id: null,
      last_activity_at: new Date('2026-12-20T10:00:00Z'),
      search_match: null,
      ...extra,
    });
    const listForUser = vi
      .fn()
      .mockResolvedValueOnce([
        row('c-secret-task', { task_id: 't-secret' }),
        row('c-denied-letter', { type: 'letter', letter_id: 'l-secret' }),
        row('c-open', { task_id: 't-open' }),
      ])
      .mockResolvedValueOnce([]);
    const deps = {
      repo: { listForUser, listMembers: vi.fn(async () => []) },
      items: { toItems: vi.fn(async (rows: { id: string }[]) => rows.map((r) => ({ id: r.id }))) },
      userProfiles: { findRefs: vi.fn(async () => []), searchByDisplayName: vi.fn(async () => []) },
      taskChat: {
        confidentialTaskIds: vi.fn(async () => new Set(['t-secret'])),
        searchIds: vi.fn(async () => []),
      },
      letterChat: {
        textDeniedLetterIds: vi.fn(async () => new Set(['l-secret'])),
        searchIds: vi.fn(async () => []),
      },
      projectReader: { allSecretProjectIds: vi.fn(async () => ['p-secret']) },
    };

    const page = await AiPrivacyContext.run(true, () =>
      executeListConversations(deps as never, 'u1', { limit: 2, scope: 'all' }),
    );
    expect(page.items.map((item) => item.id)).toEqual(['c-open']);
    expect(deps.taskChat.confidentialTaskIds).toHaveBeenCalledWith(['t-secret', 't-open']);
    expect(deps.letterChat.textDeniedLetterIds).toHaveBeenCalledWith(['l-secret']);

    // Для direct/chats дополнительный цикл проверок задач/писем не запускается.
    listForUser.mockResolvedValueOnce([row('c-dm', { type: 'direct' })]);
    const direct = await AiPrivacyContext.run(true, () =>
      executeListConversations(deps as never, 'u1', { limit: 2, scope: 'direct' }),
    );
    expect(direct.items.map((item) => item.id)).toEqual(['c-dm']);
  });
});
