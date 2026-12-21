import { describe, expect, it, vi } from 'vitest';

import { resolveChatConversationMeta } from './chat-episode-reader.helpers.js';

const PROJECT_ID = '22222222-2222-4222-8222-222222222222';

/** Юнит-тесты `resolveChatConversationMeta` (#1709): fail-closed для каналов секретных проектов. */
describe('resolveChatConversationMeta (#1709)', () => {
  it('project_channel открытого проекта → confidential: false; секретного или без projects → confidential: true', async () => {
    const conv = {
      type: 'project_channel',
      title: 'Канал проекта',
      taskId: null,
      letterId: null,
      projectId: PROJECT_ID,
    };
    const stateOf = (visibility: 'open' | 'secret') => ({
      knowledgeStates: vi.fn(
        async () => new Map([[PROJECT_ID, { status: 'active', visibility, name: 'P' }]]),
      ),
    });
    expect(await resolveChatConversationMeta(conv, { projects: stateOf('open') as never })).toEqual(
      {
        type: 'project_channel',
        label: 'Канал проекта',
        confidential: false,
        deleted: false,
      },
    );
    expect(
      (await resolveChatConversationMeta(conv, { projects: stateOf('secret') as never }))
        .confidential,
    ).toBe(true);
    expect(
      (
        await resolveChatConversationMeta(conv, {
          projects: { knowledgeStates: vi.fn(async () => new Map()) } as never,
        })
      ).confidential,
    ).toBe(true);
    expect((await resolveChatConversationMeta(conv, {})).confidential).toBe(true);
  });
});
