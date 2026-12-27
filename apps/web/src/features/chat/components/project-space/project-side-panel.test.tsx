// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

const h = vi.hoisted(() => ({
  patchMutate: vi.fn((_vars: unknown, opts?: { onSettled?: () => void }) => {
    opts?.onSettled?.();
  }),
  copyText: vi.fn(async () => undefined),
}));

vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  usePatchMessengerProject: () => ({ mutate: h.patchMutate, isPending: false }),
}));
vi.mock('../../../../shared/chat/vault-api.js', () => ({
  useProjectVaultCounts: () => ({
    data: { image: 3, video: 0, audio: 0, document: 2, link: 1 },
  }),
}));
vi.mock('../../../../shared/chat/backlinks-api.js', () => ({
  useEntityBacklinksCount: () => ({ data: { count: 4 } }),
}));
vi.mock('../../../../shared/chat/backlinks-window.js', () => ({
  BacklinksWindow: ({ open }: { open: boolean }) =>
    open ? <div data-testid="backlinks-window" /> : null,
}));
vi.mock('../../../../shared/chat/vault-window.js', () => ({
  VaultWindow: ({
    type,
    onJumpConversation,
  }: {
    type: string | null;
    onJumpConversation?: (cid: string, mid: string, tid: string | null) => void;
  }) =>
    type ? (
      <div data-testid="vault-window">
        {type}
        {onJumpConversation ? (
          <button
            type="button"
            data-testid="vault-jump-root"
            onClick={() => onJumpConversation('c-task-1', 'm-root-1', null)}
          >
            jump
          </button>
        ) : null}
      </div>
    ) : null,
}));
vi.mock('../../../../shared/chat/chat-search-panel.js', () => ({
  ChatSearchPanel: ({ active, projectId }: { active: boolean; projectId?: string }) => (
    <div data-testid="project-search">{active ? `active:${projectId}` : 'idle'}</div>
  ),
}));
vi.mock('../../../../shared/chat/conversation-members.js', () => ({
  ConversationMembersPanel: () => <div data-testid="members-panel" />,
}));
vi.mock('../../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('../../../../shared/lib/panel-expanded.js', () => ({ usePanelExpanded: () => false }));
vi.mock('../../../../shared/ui/use-frame-ready.js', () => ({ useFrameReady: () => true }));
vi.mock('sonner', () => ({ toast: vi.fn() }));

import { ProjectSidePanel } from './project-side-panel.js';

const PROJECT: ProjectMessengerItem = {
  id: '00000000-0000-4000-8000-000000000011',
  name: 'ЖК Северный',
  code: 'СЕВ-1',
  color: 'blue',
  closed: false,
  hasFolders: true,
  pinned: false,
  muted: false,
  unread: { ...EMPTY_UNREAD_BUCKETS },
  lastActivityAt: null,
  lastPreview: null,
};

const MEMBERS_CONV = {
  id: 'c-gen',
  type: 'project_chat',
  membersCount: 7,
} as unknown as ConversationListItem;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ProjectSidePanel — единая панель «О проекте» и поиск по проекту (#1510)', () => {
  it('показывает витрину, обратные ссылки, диалог подтверждения мьюта, копирование ссылки и переключение видов', () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: h.copyText },
    });
    const onViewChange = vi.fn();
    const onClose = vi.fn();
    const onJumpConversation = vi.fn();

    const { rerender } = render(
      <ProjectSidePanel
        project={PROJECT}
        membersConversation={MEMBERS_CONV}
        membersCount={9}
        muted={false}
        open
        view="files"
        onViewChange={onViewChange}
        onClose={onClose}
        onJumpConversation={onJumpConversation}
      />,
    );

    expect(screen.getByText('ЖК Северный')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();

    // Клик на звук при muted=false открывает подтверждающий диалог.
    fireEvent.click(screen.getByRole('button', { name: ui.chat.profileSound }));
    expect(screen.getByText(ui.chat.projectSpace.muteProjectConfirmTitle)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: ui.chat.projectSpace.muteProjectConfirmAction }),
    );
    expect(h.patchMutate).toHaveBeenCalledWith(
      { projectId: PROJECT.id, body: { muted: true } },
      expect.any(Object),
    );

    // Копирование ссылки, открытие витрины, обратных ссылок и участников.
    fireEvent.click(screen.getByRole('button', { name: ui.common.copyLink }));
    expect(h.copyText).toHaveBeenCalledWith(
      `${window.location.origin}/projects?cards=project:${PROJECT.id}`,
    );

    fireEvent.click(screen.getByText(ui.chat.vaultImages));
    expect(screen.getByTestId('vault-window').textContent).toContain('image');
    // Клик «Показать в чате» на корневом сообщении пробрасывает прыжок и закрывает окно витрины (#1510).
    fireEvent.click(screen.getByTestId('vault-jump-root'));
    expect(onJumpConversation).toHaveBeenCalledWith('c-task-1', 'm-root-1', null);
    expect(screen.queryByTestId('vault-window')).toBeNull();

    fireEvent.click(screen.getByText(ui.chat.entityMentions.backlinksTitle));
    expect(screen.getByTestId('backlinks-window')).toBeTruthy();

    fireEvent.click(screen.getByText(ui.chat.membersPanelTitle));
    expect(onViewChange).toHaveBeenCalledWith('members');

    // При muted=true повторный клик сразу включает звук без диалога.
    rerender(
      <ProjectSidePanel
        project={PROJECT}
        membersConversation={MEMBERS_CONV}
        membersCount={9}
        muted
        open
        view="files"
        onViewChange={onViewChange}
        onClose={onClose}
        onJumpConversation={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.chat.profileSound }));
    expect(h.patchMutate).toHaveBeenLastCalledWith({
      projectId: PROJECT.id,
      body: { muted: false },
    });

    // Режим поиска и участников.
    rerender(
      <ProjectSidePanel
        project={PROJECT}
        membersConversation={MEMBERS_CONV}
        membersCount={9}
        muted={false}
        open
        view="search"
        onViewChange={onViewChange}
        onClose={onClose}
        onJumpConversation={vi.fn()}
      />,
    );
    expect(screen.getByTestId('project-search').textContent).toBe(`active:${PROJECT.id}`);

    rerender(
      <ProjectSidePanel
        project={PROJECT}
        membersConversation={MEMBERS_CONV}
        membersCount={9}
        muted={false}
        open
        view="members"
        onViewChange={onViewChange}
        onClose={onClose}
        onJumpConversation={vi.fn()}
      />,
    );
    expect(screen.getByTestId('members-panel')).toBeTruthy();
  });
});
