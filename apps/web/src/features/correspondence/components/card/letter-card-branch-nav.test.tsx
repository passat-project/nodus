// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

import { ApiError } from '../../../../shared/api-client.js';
import { LetterCard } from './letter-card.js';

/**
 * Регрессионные тесты сохранения левой панели-«ёлочки» и истории «Назад»
 * при переходах по связанным письмам (replaceTopCard) и сброса тела письма
 * (W16-06) по key={letter.id} (#1887).
 */

const h = vi.hoisted(() => ({
  replaceTopCard: vi.fn(),
  letters: {} as Record<string, LetterDetail | undefined>,
  loadingIds: new Set<string>(),
  errors: {} as Record<string, unknown>,
  isMobile: false,
}));

/** Создаёт минимальный объект письма для моков `useLetterDetail`. */
function makeLetter(id: string, title: string): LetterDetail {
  return {
    id,
    title,
    body: { kind: 'none' },
    attachments: [],
    defaultTabs: [],
    access: { isParticipant: true, canManageRelations: true, canEdit: false },
  } as unknown as LetterDetail;
}

vi.mock('../../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../../api/letters-queries.js', () => ({
  useLetterDetail: (id: string) => ({
    data: h.loadingIds.has(id) ? undefined : h.letters[id],
    isLoading: h.loadingIds.has(id),
    error: h.errors[id] ?? null,
  }),
}));
vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: () => undefined,
}));
vi.mock('../../api/mark-letter-viewed.js', () => ({ useMarkLetterViewed: () => undefined }));
vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useLetterConversation: () => ({ data: null }),
}));
vi.mock('../../api/letters-mutations.js', () => ({
  useJoinLetter: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSpamLetter: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../../app/shell/use-card-stack.js', () => ({
  useReplaceTopCard: () => h.replaceTopCard,
  useCloseCard: () => vi.fn(),
}));
vi.mock('../../../../shared/ui/use-element-width.js', () => ({ useElementWidth: () => 1400 }));
vi.mock('../../../../shared/lib/panel-expanded.js', () => ({ usePanelExpanded: () => true }));
vi.mock('../../lib/use-close-after-registration.js', () => ({
  useCloseAfterRegistration: () => undefined,
}));
vi.mock('../../lib/use-letter-branch-width.js', () => ({
  useLetterBranchWidth: () => ({
    branchW: 280,
    dragging: false,
    onDividerDown: vi.fn(),
    onDividerReset: vi.fn(),
  }),
}));
vi.mock('../../../../shared/ui/entity-card/use-action-bar-width.js', () => ({
  useCardActionBarWidth: () => ({
    actionBarRef: vi.fn(),
    dataPref: 340,
    dataMin: 330,
    minWidth: 330,
    compact: false,
  }),
}));
vi.mock('../../lib/use-letter-card-tabs.js', () => ({
  useLetterCardTabs: () => ({
    tabHost: { hostKind: 'letter', recordId: 'l-1', projectId: null },
    sourceTabs: { runtimeIds: [], tabDefs: [], renderTab: () => null },
    prunedTabs: [],
    cardTabs: {
      widths: {},
      state: { groups: [{ id: 'g1', tabs: ['body'], active: 'body' }], focusGroupId: 'g1' },
      panelOpen: false,
      setDataWidth: vi.fn(),
      setPanelOpen: vi.fn(),
      splitIntoTwo: vi.fn(),
      setGroupWidths: vi.fn(),
      addCustomTab: vi.fn(),
      removeCustomTab: vi.fn(),
      setState: vi.fn(),
    },
    activeFileId: null,
    openAttachment: vi.fn(),
    activateChat: vi.fn(),
    onActivateTab: vi.fn(),
    onCloseFile: vi.fn(),
  }),
}));
vi.mock('../../../../shared/ui/entity-card/card-branch-slot.js', () => ({
  CardBranchSlot: ({ open, children }: { open: boolean; children: React.ReactNode }) => (
    <div data-testid="branch-slot" aria-hidden={open ? 'false' : 'true'}>
      {children}
    </div>
  ),
  CardBranchSplitter: () => null,
}));
vi.mock('../../../../shared/ui/entity-card/card-data-splitter.js', () => ({
  CardDataSplitter: () => null,
}));
vi.mock('../../../../shared/ui/entity-card/card-layout-button.js', () => ({
  CardLayoutButton: () => null,
}));
vi.mock('./letter-card-data-pane.js', () => ({
  LetterCardDataPane: ({
    letter,
    branchOpen,
    onToggleBranch,
  }: {
    letter: LetterDetail;
    branchOpen: boolean;
    onToggleBranch: () => void;
  }) => {
    const [draft, setDraft] = useState('');
    return (
      <div data-testid="data-pane" data-letter-id={letter.id} data-branch-open={String(branchOpen)}>
        <input
          aria-label="Черновик данных"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="button" onClick={onToggleBranch}>
          ветка
        </button>
      </div>
    );
  },
  LetterCardDialogs: () => null,
}));
vi.mock('./letter-side-tabs.js', () => ({
  LetterSideTabs: ({
    letter,
    layoutButton,
  }: {
    letter: LetterDetail;
    layoutButton?: React.ReactNode;
  }) => {
    const [draft, setDraft] = useState('');
    return (
      <div data-testid="side-tabs" data-letter-id={letter.id}>
        <input
          aria-label="Черновик вкладок"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        {layoutButton}
      </div>
    );
  },
}));
vi.mock('./letter-relations-drawer.js', () => ({
  LetterRelationsDrawer: ({
    rootId,
    currentId,
    canBack,
    onBack,
    onNavigate,
  }: {
    rootId: string;
    currentId: string;
    canBack: boolean;
    onBack: () => void;
    onNavigate: (id: string) => void;
  }) => {
    const [treeState, setTreeState] = useState('expanded');
    return (
      <div
        data-testid="branch-drawer"
        data-root-id={rootId}
        data-current-id={currentId}
        data-tree-state={treeState}
      >
        <button type="button" onClick={() => setTreeState('collapsed')}>
          свернуть-узел
        </button>
        <button type="button" disabled={!canBack} onClick={onBack}>
          назад
        </button>
        <button type="button" onClick={() => onNavigate('l-2')}>
          письмо-2
        </button>
        <button type="button" onClick={() => onNavigate('l-3')}>
          письмо-3
        </button>
        <button type="button" onClick={() => onNavigate('l-404')}>
          письмо-404
        </button>
      </div>
    );
  },
}));
vi.mock('./mobile-letter-card.js', () => ({
  MobileLetterCard: ({ letter }: { letter: LetterDetail }) => (
    <div data-testid="mobile-letter-card" data-letter-id={letter.id} />
  ),
}));
vi.mock('./letter-card-skeleton.js', () => ({
  LetterCardSkeleton: () => <div data-testid="letter-skeleton">скелетон</div>,
}));

beforeEach(() => {
  h.replaceTopCard.mockReset();
  h.loadingIds.clear();
  h.errors = {};
  h.isMobile = false;
  h.letters = {
    'l-1': makeLetter('l-1', 'Письмо 1'),
    'l-2': makeLetter('l-2', 'Письмо 2'),
    'l-3': makeLetter('l-3', 'Письмо 3'),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LetterCard — «ёлочка» не закрывается при переходах по связанным письмам (#1887)', () => {
  it('сохраняет открытую панель, дерево и историю «Назад» даже через промежуточную загрузку письма', () => {
    const { rerender } = render(<LetterCard letterId="l-1" />);

    // 1. Открываем «ёлочку» и меняем локальное состояние дерева (свёрнут узел).
    fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
    const drawer = screen.getByTestId('branch-drawer');
    expect(drawer.getAttribute('data-root-id')).toBe('l-1');
    expect(drawer.getAttribute('data-current-id')).toBe('l-1');
    expect((screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'свернуть-узел' }));
    expect(drawer.getAttribute('data-tree-state')).toBe('collapsed');

    // 2. Переход к связанному письму, пока его данные ещё грузятся.
    h.loadingIds.add('l-2');
    fireEvent.click(screen.getByRole('button', { name: 'письмо-2' }));
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'letter', id: 'l-2' });

    rerender(<LetterCard letterId="l-2" />);
    // Справа — скелетон, слева — та же живая открытая панель без ремаунта.
    expect(screen.getByTestId('letter-skeleton')).not.toBeNull();
    const drawerWhileLoading = screen.getByTestId('branch-drawer');
    expect(drawerWhileLoading.getAttribute('data-root-id')).toBe('l-1');
    expect(drawerWhileLoading.getAttribute('data-current-id')).toBe('l-2');
    expect(drawerWhileLoading.getAttribute('data-tree-state')).toBe('collapsed');
    expect(screen.getByTestId('branch-slot').getAttribute('aria-hidden')).toBe('false');

    // 3. Данные пришли — панель осталась открытой, «Назад» активна.
    h.loadingIds.delete('l-2');
    rerender(<LetterCard letterId="l-2" />);
    expect(screen.getByTestId('data-pane').getAttribute('data-branch-open')).toBe('true');
    expect(screen.getByTestId('data-pane').getAttribute('data-letter-id')).toBe('l-2');
    const backBtn = screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement;
    expect(backBtn.disabled).toBe(false);

    // 4. Клик «Назад» возвращает на l-1 и сохраняет панель открытой.
    fireEvent.click(backBtn);
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'letter', id: 'l-1' });
    rerender(<LetterCard letterId="l-1" />);
    expect(screen.getByTestId('branch-drawer').getAttribute('data-current-id')).toBe('l-1');
    expect((screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('сбрасывает локальные черновики панели данных и вкладок (W16-06) при смене письма, не трогая «ёлочку»', () => {
    const { rerender } = render(<LetterCard letterId="l-1" />);

    const dataInput = screen.getByLabelText('Черновик данных') as HTMLInputElement;
    const tabsInput = screen.getByLabelText('Черновик вкладок') as HTMLInputElement;
    fireEvent.change(dataInput, { target: { value: 'несохранённое поле' } });
    fireEvent.change(tabsInput, { target: { value: 'черновик вкладки' } });
    expect(dataInput.value).toBe('несохранённое поле');
    expect(tabsInput.value).toBe('черновик вкладки');

    fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
    fireEvent.click(screen.getByRole('button', { name: 'письмо-2' }));
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'letter', id: 'l-2' });
    rerender(<LetterCard letterId="l-2" />);

    // Правая часть перемонтирована по key={letter.id}: черновики сброшены.
    expect((screen.getByLabelText('Черновик данных') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Черновик вкладок') as HTMLInputElement).value).toBe('');
    // «Ёлочка» открыта и хранит корень l-1.
    expect(screen.getByTestId('branch-drawer').getAttribute('data-root-id')).toBe('l-1');
    expect(screen.getByTestId('data-pane').getAttribute('data-branch-open')).toBe('true');
  });

  it('при 404 письма оставляет «ёлочку» живой для возврата, а на мобильном рендерит 404/скелетон/карточку', () => {
    const { rerender } = render(<LetterCard letterId="l-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'ветка' }));

    // Десктоп: переход по «ёлочке» на удалённое письмо (404) сохраняет ветку открытой.
    h.letters['l-404'] = undefined;
    h.errors['l-404'] = new ApiError('NOT_FOUND', 'Не найдено', 404);
    fireEvent.click(screen.getByRole('button', { name: 'письмо-404' }));
    rerender(<LetterCard letterId="l-404" />);
    expect(screen.getByTestId('branch-drawer').getAttribute('data-current-id')).toBe('l-404');
    expect(screen.queryByTestId('data-pane')).toBeNull();
    const back = screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement;
    expect(back.disabled).toBe(false);

    // Мобильный режим: 404, скелетон и сама мобильная карточка.
    h.isMobile = true;
    rerender(<LetterCard letterId="l-404" />);
    expect(screen.queryByTestId('branch-drawer')).toBeNull();
    expect(screen.queryByTestId('mobile-letter-card')).toBeNull();

    h.loadingIds.add('l-2');
    rerender(<LetterCard letterId="l-2" />);
    expect(screen.getByTestId('letter-skeleton')).not.toBeNull();

    h.loadingIds.delete('l-2');
    rerender(<LetterCard letterId="l-2" />);
    expect(screen.getByTestId('mobile-letter-card').getAttribute('data-letter-id')).toBe('l-2');
  });
});
