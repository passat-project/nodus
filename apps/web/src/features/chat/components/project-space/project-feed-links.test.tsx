// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

vi.mock('../../../../shared/chat/jump-store.js', () => ({
  useFlashStore: (sel: (s: { messageId: string | null }) => unknown) => sel({ messageId: null }),
}));
vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  usePatchMessengerProject: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { registerLinkPreview } from '../../../../shared/chat/link-previews.js';
import { ProjectFeedCardView } from './project-feed-card.js';
import { ProjectList } from './project-list.js';

afterEach(cleanup);

/** Обёртка с QueryClient для компонентов пространства проекта. */
function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('Инлайн-ссылки на сущности в Ленте и списке проектов (#1412)', () => {
  it('ProjectFeedCardView разворачивает ?cards=task: в активную инлайн-ссылку без сырого URL', () => {
    const taskUuid = '5577e3bb-8658-4265-8b3d-b198b32131db';
    registerLinkPreview('task', ({ id, passive }) => (
      <span data-testid={`feed-task-${id}`} data-passive={String(Boolean(passive))}>
        Замоделировать АР2 в ревите
      </span>
    ));

    const card: ProjectFeedCard = {
      id: 'c-link',
      kind: 'channel_post',
      conversationId: 'conv-1',
      title: 'Канал',
      entityId: null,
      entityNumber: null,
      entityStatus: null,
      entityClosed: false,
      rootMessageId: 'm-link',
      rootSeq: 1,
      at: '2026-12-10T10:51:00.000Z',
      isMember: true,
      canJoin: false,
      following: true,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      hiddenCount: 0,
      totalRepliesCount: 0,
      participants: [{ id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null }],
      previewMessages: [
        {
          id: 'm-link',
          seq: 1,
          author: { id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null },
          text: `Важная задача! https://nodus.by/projects?cards=task:${taskUuid}`,
          createdAt: '2026-12-10T10:51:00.000Z',
          hasAttachments: false,
          urgent: false,
        },
      ],
    };

    const { container } = wrap(
      <ProjectFeedCardView card={card} open={false} onToggleDiscussion={vi.fn()} />,
    );
    const el = screen.getByTestId(`feed-task-${taskUuid}`);
    expect(el.getAttribute('data-passive')).toBe('false');
    expect(container.textContent).toContain('Важная задача!');
    expect(container.textContent).not.toContain('https://nodus.by');
  });

  it('ProjectList рендерит ссылку в сниппете последнего сообщения в пассивном режиме', () => {
    const taskUuid = '8877e3bb-8658-4265-8b3d-b198b32131db';
    registerLinkPreview('task', ({ id, passive }) => (
      <span data-testid={`list-task-${id}`} data-passive={String(Boolean(passive))}>
        Спроектировать АР1
      </span>
    ));

    const project: ProjectMessengerItem = {
      id: 'p-1',
      name: 'Тестовый проект',
      code: 'ТП-1',
      color: 'blue',
      icon: 'file-text',
      closed: false,
      hasFolders: false,
      pinned: false,
      muted: false,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      lastActivityAt: '2026-12-10T10:51:00.000Z',
      lastPreview: {
        branchKind: 'project_chat',
        branchTitle: 'Общий чат',
        authorName: 'Алиса Иванова',
        text: `Проверь https://nodus.by/projects?cards=task:${taskUuid}`,
      },
    };

    const { container } = wrap(
      <ProjectList
        projects={[project]}
        includeClosed={false}
        searching={false}
        onToggleIncludeClosed={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const el = screen.getByTestId(`list-task-${taskUuid}`);
    expect(el.getAttribute('data-passive')).toBe('true');
    expect(container.textContent).not.toContain('https://nodus.by');
  });

  it('channel_post без ответов с обычным/тихим непрочитанным сохраняет пилюлю +N новых (#1761)', () => {
    const card: ProjectFeedCard = {
      id: 'c-post-root-unread',
      kind: 'channel_post',
      conversationId: 'conv-ch',
      rootMessageId: 'root-2',
      rootSeq: 6,
      title: 'Новый пост канала',
      entityId: null,
      entityNumber: null,
      entityStatus: null,
      entityClosed: false,
      at: '2026-12-10T10:51:00.000Z',
      isMember: true,
      canJoin: false,
      following: true,
      unread: { ...EMPTY_UNREAD_BUCKETS, normal: 1 },
      hiddenCount: 0,
      totalRepliesCount: 0,
      participants: [],
      previewMessages: [],
    };
    wrap(<ProjectFeedCardView card={card} open={false} onToggleDiscussion={vi.fn()} />);
    expect(screen.getByText('+1 новое')).toBeTruthy();
    expect(screen.queryByText(/0 ответов/)).toBeNull();
  });
});
