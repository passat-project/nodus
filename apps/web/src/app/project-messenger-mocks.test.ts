// @vitest-environment jsdom
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  chatUnreadSummarySchema,
  conversationListItemSchema,
  projectFeedCardSchema,
  projectMessengerItemSchema,
  projectNodeConversationResultSchema,
  projectNodesSummarySchema,
  sendProjectNodeMessageResultSchema,
} from '@nodus/contracts';

import { cid } from '../shared/mocks/data/chat-ids.js';
import { nodeIds } from '../shared/mocks/data/project-node-ids.js';
import { projectRefs } from '../shared/mocks/data/task-item-factory.js';
import { chatHandlers } from '../features/chat/api/mocks/chat-handlers.js';
import { structureNodeHandlers } from '../features/projects/api/mocks/structure-node-handlers.js';

const server = setupServer(...chatHandlers, ...structureNodeHandlers);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const API = '/api/v1';

describe('MSW-паритет пространства проекта в мессенджере (#456)', () => {
  it('разделяет 4 потока, скрывает завершённые при 0 непрочитанных и дедуплицирует total', async () => {
    const chatsRes = await fetch(`${API}/chat/conversations?scope=chats`);
    const chatsJson = (await chatsRes.json()) as { items: unknown[] };
    const chats = chatsJson.items.map((item) => conversationListItemSchema.parse(item));
    expect(chats.some((c) => c.type === 'project_channel' && c.project !== null)).toBe(false);
    expect(chats.some((c) => c.type === 'project_channel' && c.project === null)).toBe(true);

    const tasksDefault = (await (await fetch(`${API}/chat/conversations?scope=tasks`)).json()) as {
      items: Array<{ id: string }>;
    };
    expect(tasksDefault.items.some((c) => c.id === cid(221))).toBe(false);

    const tasksWithClosed = (await (
      await fetch(`${API}/chat/conversations?scope=tasks&includeClosed=true`)
    ).json()) as { items: Array<{ id: string }> };
    expect(tasksWithClosed.items.some((c) => c.id === cid(221))).toBe(true);

    const summaryRaw = await (await fetch(`${API}/chat/conversations/unread-summary`)).json();
    const summary = chatUnreadSummarySchema.parse(summaryRaw);
    const sumImportant =
      summary.chats.important +
      summary.projects.important +
      summary.tasks.important +
      summary.letters.important;
    expect(summary.total.important).toBeLessThanOrEqual(sumImportant);
    expect(summary.projects.urgent).toBeGreaterThanOrEqual(1);
  });

  it('отдаёт список проектов, общую «Ленту» ASC с readOnly-задачей и сводку папок', async () => {
    const projectsJson = (await (await fetch(`${API}/chat/projects`)).json()) as {
      items: unknown[];
    };
    const activeProjects = projectsJson.items.map((item) => projectMessengerItemSchema.parse(item));
    expect(activeProjects.some((p) => p.id === projectRefs.p4.id && p.hasFolders)).toBe(true);
    expect(activeProjects.some((p) => p.id === projectRefs.p2.id && !p.hasFolders)).toBe(true);
    expect(activeProjects.some((p) => p.id === projectRefs.p3.id)).toBe(false);

    const projectsClosed = (await (
      await fetch(`${API}/chat/projects?includeClosed=true`)
    ).json()) as { items: Array<{ id: string }> };
    expect(projectsClosed.items.some((p) => p.id === projectRefs.p3.id)).toBe(true);

    const feedJson = (await (
      await fetch(`${API}/chat/projects/${projectRefs.p4.id}/feed`)
    ).json()) as { items: unknown[] };
    const feed = feedJson.items.map((card) => projectFeedCardSchema.parse(card));
    expect(feed.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < feed.length; i += 1) {
      expect(feed[i]!.at >= feed[i - 1]!.at).toBe(true);
    }
    const foreignTask = feed.find((c) => c.conversationId === cid(220));
    expect(foreignTask?.isMember).toBe(false);
    expect(foreignTask?.canJoin).toBe(true);
    expect(foreignTask?.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });

    const summaryJson = await (
      await fetch(`${API}/chat/projects/${projectRefs.p4.id}/nodes-summary`)
    ).json();
    const nodesSummary = projectNodesSummarySchema.parse(summaryJson);
    expect(nodesSummary.items.some((i) => i.nodeId === nodeIds.b1kr)).toBe(true);
  });

  it('поддерживает ленивое создание project_node, follow, join и 409 при удалении папки с перепиской', async () => {
    const emptyNodeRes = await fetch(
      `${API}/chat/conversations/by-project/${projectRefs.p4.id}/nodes/${nodeIds.b2ar}`,
    );
    const emptyNode = projectNodeConversationResultSchema.parse(await emptyNodeRes.json());
    expect(emptyNode.conversation).toBeNull();

    const createdRes = await fetch(
      `${API}/chat/conversations/by-project/${projectRefs.p4.id}/nodes/${nodeIds.b2ar}/messages`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Начинаем обсуждение АР по Зданию 2' }),
      },
    );
    expect(createdRes.status).toBe(201);
    const created = sendProjectNodeMessageResultSchema.parse(await createdRes.json());
    expect(created.conversation.type).toBe('project_node');
    expect(created.conversation.following).toBe(true);

    const delRes = await fetch(`${API}/projects/${projectRefs.p4.id}/nodes/${nodeIds.b2ar}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(409);

    const unfollowRes = await fetch(`${API}/chat/conversations/${created.conversation.id}/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ following: false }),
    });
    expect(await unfollowRes.json()).toEqual({ following: false });

    const joinRes = await fetch(`${API}/chat/conversations/${cid(220)}/join`, { method: 'POST' });
    const joined = conversationListItemSchema.parse(await joinRes.json());
    expect(joined.readOnly).toBe(false);
  });
});
