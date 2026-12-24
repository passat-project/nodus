import { describe, expect, it, vi } from 'vitest';

import { ChatEpisodeReaderProvider } from './chat-episode-reader.provider.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const OPEN_PROJ = 'aaaaaaaa-1111-4111-8111-111111111111';
const SECRET_PROJ = 'bbbbbbbb-2222-4222-8222-222222222222';

/** Собирает `ChatEpisodeReaderProvider` с заданной беседой и картой видимости проектов. */
function makeProvider(
  conversation: {
    type: string;
    title: string | null;
    taskId: string | null;
    letterId: string | null;
    projectId: string | null;
  },
  projectVisibilities?: Record<string, 'open' | 'secret'>,
): ChatEpisodeReaderProvider {
  const prisma = {
    conversation: { findUnique: vi.fn(async () => conversation) },
    message: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  };
  const users = { findRefs: vi.fn(async () => []) };
  const projects = projectVisibilities
    ? {
        knowledgeStates: vi.fn(async (ids: readonly string[]) => {
          const map = new Map<string, { visibility: 'open' | 'secret'; status: string }>();
          for (const id of ids) {
            const vis = projectVisibilities[id];
            if (vis) map.set(id, { visibility: vis, status: 'active' });
          }
          return map;
        }),
      }
    : undefined;
  return new ChatEpisodeReaderProvider(
    prisma as never,
    users as never,
    undefined,
    undefined,
    projects as never,
  );
}

describe('ChatEpisodeReaderProvider: видимость проектных бесед (#1833, ADR-0050)', () => {
  const vis = { [OPEN_PROJ]: 'open' as const, [SECRET_PROJ]: 'secret' as const };

  it('открытые project_chat, project_node и project_channel не конфиденциальны', async () => {
    for (const type of ['project_chat', 'project_node', 'project_channel'] as const) {
      const provider = makeProvider(
        { type, title: 'Открытый проект', taskId: null, letterId: null, projectId: OPEN_PROJ },
        vis,
      );
      expect((await provider.loadConversationMeta(CONV_ID)).confidential).toBe(false);
    }
  });

  it('секретные проектные беседы и битые project_chat/project_node без projectId — fail-closed', async () => {
    for (const type of ['project_chat', 'project_node', 'project_channel'] as const) {
      const secret = makeProvider(
        { type, title: 'Секрет', taskId: null, letterId: null, projectId: SECRET_PROJ },
        vis,
      );
      expect((await secret.loadConversationMeta(CONV_ID)).confidential).toBe(true);
    }
    for (const type of ['project_chat', 'project_node'] as const) {
      const broken = makeProvider(
        { type, title: 'Битый', taskId: null, letterId: null, projectId: null },
        vis,
      );
      expect((await broken.loadConversationMeta(CONV_ID)).confidential).toBe(true);
    }
  });

  it('самостоятельный project_channel без projectId («Замечания Нодуса») открыт для векторизации', async () => {
    const standalone = makeProvider(
      {
        type: 'project_channel',
        title: 'Замечания Нодуса',
        taskId: null,
        letterId: null,
        projectId: null,
      },
      vis,
    );
    expect((await standalone.loadConversationMeta(CONV_ID)).confidential).toBe(false);
  });
});
