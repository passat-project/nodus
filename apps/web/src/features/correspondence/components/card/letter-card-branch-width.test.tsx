// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

import { LetterCard } from './letter-card.js';

/**
 * Регрессионный тест ширины «ёлочки» связей в карточке входящего письма (#1887, #1994):
 * на 1024–1440px с широким нижним баром действий (`dataMin > minWidth`) расчёт
 * `branchRendered` должен использовать компактный предел `minWidth`, как в `TaskCard`,
 * чтобы «ёлочка» не схлопывалась при переходе на входящее письмо.
 */

const h = vi.hoisted(() => ({
  rowWidth: 1040,
  dataMin: 480,
  minWidth: 320,
}));

function makeIncomingLetter(id: string): LetterDetail {
  return {
    id,
    title: 'Входящее письмо с широким нижним баром',
    body: { kind: 'none' },
    attachments: [],
    defaultTabs: [],
    access: { isParticipant: true, canManageRelations: true, canEdit: false },
  } as unknown as LetterDetail;
}

vi.mock('../../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('../../api/letters-queries.js', () => ({
  useLetterDetail: (id: string) => ({
    data: makeIncomingLetter(id),
    isLoading: false,
    error: null,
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
  useReplaceTopCard: () => vi.fn(),
  useCloseCard: () => vi.fn(),
}));
vi.mock('../../../../shared/ui/use-element-width.js', () => ({
  useElementWidth: () => h.rowWidth,
}));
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
    dataMin: h.dataMin,
    minWidth: h.minWidth,
    compact: true,
  }),
}));
vi.mock('../../lib/use-letter-card-tabs.js', () => ({
  useLetterCardTabs: () => ({
    tabHost: { hostKind: 'letter', recordId: 'in-1', projectId: null },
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
  CardBranchSlot: ({
    open,
    width,
    children,
  }: {
    open: boolean;
    width: number;
    children: React.ReactNode;
  }) => (
    <div data-testid="branch-slot" data-width={String(width)} aria-hidden={open ? 'false' : 'true'}>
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
  LetterCardDataPane: ({ onToggleBranch }: { onToggleBranch: () => void }) => (
    <button type="button" onClick={onToggleBranch}>
      Открыть связи
    </button>
  ),
  LetterCardDialogs: () => null,
}));
vi.mock('./letter-side-tabs.js', () => ({ LetterSideTabs: () => <div data-testid="side-tabs" /> }));
vi.mock('./letter-relations-drawer.js', () => ({
  LetterRelationsDrawer: () => <div data-testid="relations-drawer" />,
}));
vi.mock('./letter-card-skeleton.js', () => ({ LetterCardSkeleton: () => null }));
vi.mock('./mobile-letter-card.js', () => ({ MobileLetterCard: () => null }));
vi.mock('./use-letter-chat-panel.js', () => ({
  useLetterChatPanel: () => ({
    requested: false,
    sideTabsProps: {},
    sidePanelProps: () => ({}),
  }),
}));

afterEach(cleanup);

describe('LetterCard — расчёт ширины «ёлочки» для входящих писем (#1994)', () => {
  it('не схлопывает панель связей на 960px, когда dataMin (480px) больше minWidth (320px)', () => {
    h.rowWidth = 960;
    h.dataMin = 480;
    h.minWidth = 320;
    render(<LetterCard letterId="in-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть связи' }));
    const slot = screen.getByTestId('branch-slot');
    // Со старым dataMin (480): 480 + 280 + 280 = 1040 > 960 → схлопывалась.
    // С minWidth (320): 960 - 320 - 280 = 360 >= 280 → панель открыта.
    expect(slot.getAttribute('aria-hidden')).toBe('false');
    expect(slot.getAttribute('data-width')).toBe('280');
  });

  it('скрывает панель связей, только если даже при minWidth не хватает места под chatMin + branchW', () => {
    h.rowWidth = 800;
    h.dataMin = 480;
    h.minWidth = 320;
    render(<LetterCard letterId="in-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть связи' }));
    // 800 - 320 (minWidth) - 280 (chatMin) = 200 < 280 → места действительно нет.
    expect(screen.getByTestId('branch-slot').getAttribute('aria-hidden')).toBe('true');
  });
});
