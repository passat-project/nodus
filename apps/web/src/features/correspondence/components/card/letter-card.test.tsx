// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  compact: false,
  isMobile: false,
  sideTabsMounts: 0,
  mobileMounts: 0,
}));
vi.mock('../../../../shared/ui/entity-card/use-action-bar-width.js', () => ({
  useCardActionBarWidth: () => ({
    actionBarRef: vi.fn(),
    dataPref: 340,
    dataMin: 330,
    minWidth: 330,
    compact: h.compact,
  }),
}));
vi.mock('../../../../shared/ui/use-element-width.js', () => ({ useElementWidth: () => 1400 }));
vi.mock('../../../../shared/lib/panel-expanded.js', () => ({ usePanelExpanded: () => true }));
vi.mock('../../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => h.isMobile }));
vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useCloseCard: () => vi.fn() }));
vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: () => undefined,
}));
vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useLetterConversation: () => ({ data: null }),
}));
vi.mock('../../api/letters-mutations.js', () => ({
  useDeleteSpamLetter: () => ({ mutate: vi.fn(), isPending: false }),
  useJoinLetter: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../api/mark-letter-viewed.js', () => ({ useMarkLetterViewed: () => undefined }));
vi.mock('../../api/letters-queries.js', () => ({
  useLetterDetail: (id: string) => ({
    data: {
      id,
      access: { isParticipant: false, canManageRelations: false, canEdit: false },
    } as unknown as LetterDetail,
    isLoading: false,
    error: null,
  }),
}));
vi.mock('../../lib/use-close-after-registration.js', () => ({
  useCloseAfterRegistration: () => undefined,
}));
vi.mock('../../lib/use-letter-branch.js', () => ({
  useLetterBranch: () => ({
    open: false,
    mounted: false,
    toggle: vi.fn(),
    rootId: 'l1',
    canBack: false,
    back: vi.fn(),
    navigate: vi.fn(),
    close: vi.fn(),
  }),
}));
vi.mock('../../lib/use-letter-branch-width.js', () => ({
  useLetterBranchWidth: () => ({
    branchW: 0,
    dragging: false,
    onDividerDown: vi.fn(),
    onDividerReset: vi.fn(),
  }),
}));
vi.mock('../../lib/use-letter-card-tabs.js', () => ({
  useLetterCardTabs: () => ({
    tabHost: {},
    sourceTabs: {},
    prunedTabs: [],
    cardTabs: {
      widths: {},
      state: { groups: [] },
      panelOpen: false,
      setDataWidth: vi.fn(),
      setPanelOpen: vi.fn(),
      splitIntoTwo: vi.fn(),
      setGroupWidths: vi.fn(),
      addCustomTab: vi.fn(),
      removeCustomTab: vi.fn(),
    },
    activeFileId: null,
    openAttachment: vi.fn(),
    activateChat: vi.fn(),
    onActivateTab: vi.fn(),
    onCloseFile: vi.fn(),
  }),
}));
vi.mock('./letter-card-data-pane.js', () => ({
  LetterCardDataPane: ({ compact }: { compact?: boolean }) => (
    <output data-testid="letter-pane-compact">{String(Boolean(compact))}</output>
  ),
  LetterCardDialogs: () => null,
}));
import { useEffect } from 'react';

vi.mock('./letter-side-tabs.js', () => ({
  LetterSideTabs: () => {
    useEffect(() => {
      h.sideTabsMounts += 1;
    }, []);
    return <div>вкладки</div>;
  },
}));
vi.mock('./letter-relations-drawer.js', () => ({ LetterRelationsDrawer: () => null }));
vi.mock('./mobile-letter-card.js', () => ({
  MobileLetterCard: () => {
    useEffect(() => {
      h.mobileMounts += 1;
    }, []);
    return <div data-testid="mobile-card" />;
  },
}));
vi.mock('./letter-card-skeleton.js', () => ({ LetterCardSkeleton: () => <div>скелетон</div> }));
vi.mock('../../../../shared/ui/entity-card/card-branch-slot.js', () => ({
  CardBranchSlot: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardBranchSplitter: () => null,
}));
vi.mock('../../../../shared/ui/entity-card/card-data-splitter.js', () => ({
  CardDataSplitter: () => null,
}));

import { LetterCard } from './letter-card.js';

afterEach(() => {
  cleanup();
  h.compact = false;
  h.isMobile = false;
  h.sideTabsMounts = 0;
  h.mobileMounts = 0;
});

describe('карточка письма: проводка компактного бара (#1539) и сброс состояния (W2-28)', () => {
  it('передаёт compact из useCardActionBarWidth в панель данных письма', () => {
    const { rerender } = render(<LetterCard letterId="l1" />);
    expect(screen.getByTestId('letter-pane-compact').textContent).toBe('false');
    h.compact = true;
    rerender(<LetterCard letterId="l1" />);
    expect(screen.getByTestId('letter-pane-compact').textContent).toBe('true');
  });

  it('пересоздаёт LetterSideTabs и MobileLetterCard по key={letter.id} при смене письма', () => {
    const { rerender } = render(<LetterCard letterId="l1" />);
    expect(h.sideTabsMounts).toBe(1);
    rerender(<LetterCard letterId="l2" />);
    expect(h.sideTabsMounts).toBe(2);

    cleanup();
    h.isMobile = true;
    const mobile = render(<LetterCard letterId="l1" />);
    expect(h.mobileMounts).toBe(1);
    mobile.rerender(<LetterCard letterId="l2" />);
    expect(h.mobileMounts).toBe(2);
  });
});
