// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type LetterAssignment,
  type LetterDetail,
  type PinnedCardTab,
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
import { CardAddTabDialog } from './card-add-tab-dialog.js';
import { CardAddTabPopover } from './card-add-tab-popover.js';
import { CardDefaultTabsEditor } from './card-default-tabs-editor.js';
import { CardRelatedChatTab } from './card-related-chat-tab.js';
import { CardRelatedRecordsTab } from './card-related-records-tab.js';
import { CardSourceTabBody } from './card-source-tab-body.js';

const REG_1 = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Выдачи',
  archivedAt: null,
} as unknown as Registry;

const VIEW_1 = {
  id: '00000000-0000-4000-8000-000000000020',
  name: 'Открытые задачи',
  entity: 'task',
} as unknown as SavedView;

beforeEach(() => {
  mocks.registries = [REG_1];
  mocks.savedViews = [VIEW_1];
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

describe('CardDefaultTabsEditor (#637)', () => {
  it('добавляет закреплённую вкладку, меняет порядок и удаляет; в readOnly скрывает управление', () => {
    const onChange = vi.fn();
    const initial: PinnedCardTab[] = [
      {
        id: 't1',
        title: 'Первая',
        source: { kind: 'registry', registryId: REG_1.id, scope: 'record' },
      },
      { id: 't2', title: 'Вторая', source: { kind: 'related_records' } },
    ];
    const { rerender } = render(
      <CardDefaultTabsEditor hostKind="task" tabs={initial} onChange={onChange} />,
    );

    expect(screen.getByText('Первая')).toBeTruthy();
    expect(screen.getByText('Вторая')).toBeTruthy();

    // Поднять вторую вверх.
    fireEvent.click(screen.getAllByRole('button', { name: ui.cardSourceTabs.moveUp })[1]!);
    expect(onChange).toHaveBeenLastCalledWith([initial[1], initial[0]]);

    // Удалить первую.
    fireEvent.click(screen.getAllByRole('button', { name: ui.cardSourceTabs.removeTab })[0]!);
    expect(onChange).toHaveBeenLastCalledWith([initial[1]]);

    // Добавить новую (реестр по умолчанию = Выдачи).
    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.addTab }));
    const lastCall = onChange.mock.calls.at(-1)![0] as PinnedCardTab[];
    expect(lastCall).toHaveLength(3);
    expect(lastCall[2]!.title).toBe('Выдачи');
    expect(lastCall[2]!.source).toEqual({
      kind: 'registry',
      registryId: REG_1.id,
      scope: 'record',
    });

    // readOnly скрывает форму добавления и кнопки удаления.
    rerender(<CardDefaultTabsEditor hostKind="task" tabs={[]} onChange={onChange} readOnly />);
    expect(screen.getByText(ui.cardSourceTabs.emptyDefaultTabs)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.cardSourceTabs.addTab })).toBeNull();
  });
});

describe('CardAddTabPopover и CardAddTabDialog (#637)', () => {
  it('показывает подсказки отсутствия проекта/папки и добавляет личную вкладку', () => {
    const onAdd = vi.fn();
    render(
      <CardAddTabPopover
        host={{ hostKind: 'task', recordId: 't1', projectId: null, nodeId: null }}
        currentCount={0}
        open
        onOpenChange={() => undefined}
        onAdd={onAdd}
      />,
    );
    expect(screen.getByText(ui.cardSourceTabs.noProjectHint)).toBeTruthy();
    expect(screen.getByText(ui.cardSourceTabs.noFolderHint)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.openTab }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Выдачи',
      source: { kind: 'registry', registryId: REG_1.id, scope: 'record' },
    });
  });

  it('CardAddTabDialog открывает личный реестр в рамке проекта', () => {
    const onAdd = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <CardAddTabDialog
        open
        onOpenChange={onOpenChange}
        host={{ hostKind: 'project', recordId: 'p1', projectId: 'p1' }}
        currentCount={0}
        onlySources={['registry']}
        onAdd={onAdd}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.openTab }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]![0]).toMatchObject({
      source: { kind: 'registry', registryId: REG_1.id, scope: 'project' },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('CardRelatedRecordsTab, CardRelatedChatTab и CardSourceTabBody (#637)', () => {
  it('CardRelatedRecordsTab: рендерит задачи/подзадачи и письма/поручения, клик вызывает openCardViaBridge', () => {
    const subtask = {
      id: 'sub-1',
      number: 22,
      title: 'Подзадача',
      stage: { name: 'В работе' },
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
        subtasks={[subtask]}
      />,
    );

    fireEvent.click(screen.getByText('Связанная'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'rel-1' }, expect.anything());
    fireEvent.click(screen.getByText('Подзадача'));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'sub-1' }, expect.anything());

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

  it('CardSourceTabBody: диспетчеризует registry, saved_view, related_chat, related_records и недоступный реестр', () => {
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

    // Недоступный реестр → заглушка без краша.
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

    // related_chat + related_records (задача и письмо).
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
