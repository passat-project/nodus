// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type LetterAssignment,
  type LetterDetail,
  type Registry,
  type SavedView,
  type TaskListItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  registries: [] as Registry[],
  savedViews: [] as SavedView[],
  conversation: { data: null as unknown, isLoading: false, error: null as unknown },
  openCard: vi.fn(),
}));

vi.mock('../registries/api/registries-api.js', () => ({
  useRegistries: vi.fn(() => ({ data: mocks.registries, isSuccess: true })),
  useRegistry: vi.fn(() => ({ data: mocks.registries[0] ?? null, isLoading: false })),
}));
vi.mock('../views/list-ext/saved-views-api.js', () => ({
  useCatalogSavedViews: vi.fn(() => ({ data: mocks.savedViews, isSuccess: true })),
  useSavedView: vi.fn(() => ({
    data: mocks.savedViews[0] ?? null,
    isLoading: false,
    isError: false,
  })),
}));
vi.mock('../custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: vi.fn(() => ({ data: [] })),
  customFieldValuesOf: () => ({}),
}));
vi.mock('../chat/chat-queries.js', () => ({
  useTaskConversation: vi.fn(() => mocks.conversation),
}));
vi.mock('../chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="conversation-pane">{conversationId}</div>
  ),
}));
vi.mock('../registries/components/registry-table-view.js', () => ({
  RegistryTableView: ({
    registry,
    scope,
  }: {
    registry: Registry;
    scope?: { kind: string; id: string };
  }) => (
    <div data-testid="registry-table-view" data-scope={`${scope?.kind}:${scope?.id}`}>
      {registry.name}
    </div>
  ),
}));
vi.mock('../lib/card-bridge.js', () => ({
  openCardViaBridge: (...args: unknown[]) => mocks.openCard(...args),
}));

import { ApiError } from '../api-client.js';
import { CardRelatedChatTab } from './card-related-chat-tab.js';
import { CardRelatedRecordsTab } from './card-related-records-tab.js';
import { CardSourceTabBody } from './card-source-tab-body.js';

const REG_1 = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Выдачи',
  archivedAt: null,
} as unknown as Registry;

beforeEach(() => {
  mocks.registries = [REG_1];
  mocks.savedViews = [];
  mocks.conversation = {
    data: { id: 'conv-1', type: 'task', unreadCount: 0 },
    isLoading: false,
    error: null,
  };
  mocks.openCard.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CardRelatedRecordsTab, CardRelatedChatTab и CardSourceTabBody (#637)', () => {
  it('CardRelatedRecordsTab: рендерит задачи/подзадачи и письма/поручения, клик вызывает openCardViaBridge', () => {
    const subtask = {
      id: 'sub-1',
      number: 22,
      title: 'Подзадача',
      stage: { name: 'В работе' },
    } as unknown as TaskListItem;
    const tempSubtask = {
      id: 'temp-sub-2',
      number: 0,
      title: 'Оптимистичная подзадача',
      stage: { name: 'Новая' },
    } as unknown as TaskListItem;
    const { rerender } = render(
      <CardRelatedRecordsTab
        hostKind="task"
        relations={[
          {
            id: 'rel-1',
            number: 11,
            title: 'Связанная',
            relationKind: 'blocks',
            direction: 'outgoing',
          },
        ]}
        subtasks={[subtask, tempSubtask]}
      />,
    );

    fireEvent.click(screen.getByText('Связанная'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'rel-1' }, expect.anything());
    fireEvent.click(screen.getByText('Подзадача'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'sub-1' }, expect.anything());
    const tempBtn = screen.getByText('Оптимистичная подзадача').closest('button')!;
    expect(tempBtn.disabled).toBe(true);
    expect(tempBtn.textContent).toContain('…');
    expect(tempBtn.textContent).not.toContain('#0');
    mocks.openCard.mockClear();
    fireEvent.click(tempBtn);
    expect(mocks.openCard).not.toHaveBeenCalled();

    const letter = {
      id: 'l-1',
      replyTo: { id: 'l-0', regNumber: 'Вх-1', subject: 'Запрос' },
      replies: [{ id: 'l-2', regNumber: 'Исх-2', subject: 'Ответ' }],
      attachedRefs: [],
    } as unknown as LetterDetail;
    const assignment = {
      taskId: 't-9',
      number: 99,
      title: 'Поручение',
      stage: { name: 'Новая' },
    } as unknown as LetterAssignment;
    rerender(
      <CardRelatedRecordsTab hostKind="letter" letter={letter} assignments={[assignment]} />,
    );
    fireEvent.click(screen.getByText('Поручение'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: 't-9' }, expect.anything());
    fireEvent.click(screen.getByText('Запрос'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'letter', id: 'l-0' }, expect.anything());
  });

  it('CardRelatedChatTab: переключает задачи при >1, показывает заглушку при 0 и 404', () => {
    const { rerender } = render(
      <CardRelatedChatTab
        tasks={[
          { id: 't1', number: 1, title: 'Первая', relationKind: 'relates', direction: 'outgoing' },
          { id: 't2', number: 2, title: 'Вторая', relationKind: 'relates', direction: 'incoming' },
        ]}
      />,
    );
    expect(screen.getByTestId('conversation-pane').textContent).toBe('conv-1');
    fireEvent.click(screen.getByText('Вторая'));

    mocks.conversation = {
      data: null,
      isLoading: false,
      error: new ApiError('NOT_FOUND', 'Not found', 404),
    };
    rerender(
      <CardRelatedChatTab
        tasks={[
          { id: 't1', number: 1, title: 'Первая', relationKind: 'relates', direction: 'outgoing' },
        ]}
      />,
    );
    expect(screen.getByText(ui.tasks.discussionMembersOnly)).toBeTruthy();

    rerender(<CardRelatedChatTab tasks={[]} />);
    expect(screen.getByText(ui.cardSourceTabs.relatedChat.noVisibleTasks)).toBeTruthy();
  });

  it('CardSourceTabBody: диспетчеризует registry, related_chat, related_records и недоступный реестр', () => {
    const { rerender } = render(
      <CardSourceTabBody
        tab={{
          id: 't1',
          title: 'Выдачи',
          source: { kind: 'registry', registryId: REG_1.id, scope: 'record' },
        }}
        host={{ hostKind: 'task', recordId: 'task-42', projectId: 'prj-1' }}
      />,
    );
    const view = screen.getByTestId('registry-table-view');
    expect(view.textContent).toBe('Выдачи');
    expect(view.dataset.scope).toBe('task:task-42');

    mocks.registries = [];
    rerender(
      <CardSourceTabBody
        tab={{
          id: 't-miss',
          title: 'Удалённый',
          source: {
            kind: 'registry',
            registryId: '00000000-0000-4000-8000-000000000099',
            scope: 'record',
          },
        }}
        host={{ hostKind: 'task', recordId: 'task-42', projectId: 'prj-1' }}
      />,
    );
    expect(screen.getByText(ui.cardSourceTabs.registryUnavailable)).toBeTruthy();

    rerender(
      <CardSourceTabBody
        tab={{
          id: 't-chat',
          title: 'Чат',
          source: { kind: 'related_chat', relationKind: 'blocks' },
        }}
        host={{ hostKind: 'task', recordId: 'task-42', projectId: 'prj-1' }}
        relatedTasks={[
          {
            id: 'r1',
            number: 5,
            title: 'Связанная',
            relationKind: 'blocks',
            direction: 'outgoing',
          },
        ]}
      />,
    );
    expect(screen.getByTestId('conversation-pane').textContent).toBe('conv-1');

    rerender(
      <CardSourceTabBody
        tab={{ id: 't-rel', title: 'Связанные', source: { kind: 'related_records' } }}
        host={{ hostKind: 'task', recordId: 'task-42', projectId: 'prj-1' }}
        relatedTasks={[]}
        subtasks={[]}
      />,
    );
    expect(screen.getByText(ui.cardSourceTabs.relatedRecords.emptyTask)).toBeTruthy();

    const emptyLetter = {
      id: 'l-1',
      replyTo: null,
      replies: [],
      attachedRefs: [],
    } as unknown as LetterDetail;
    rerender(
      <CardSourceTabBody
        tab={{ id: 't-rel-l', title: 'Связанные', source: { kind: 'related_records' } }}
        host={{ hostKind: 'letter', recordId: 'l-1', projectId: null }}
        letter={emptyLetter}
        assignments={[]}
      />,
    );
    expect(screen.getByText(ui.cardSourceTabs.relatedRecords.emptyLetter)).toBeTruthy();
  });
});
