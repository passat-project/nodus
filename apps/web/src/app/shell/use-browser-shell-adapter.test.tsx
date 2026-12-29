// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backActiveTab,
  forwardActiveTab,
  getActiveTabHref,
  getActiveTabRouter,
  navigateActiveTab,
  openActiveTabCard,
  openActiveTabCards,
  openActiveTabMessengerCard,
  replaceTopActiveTabCard,
  useActiveTabLocation,
} from '../../shared/lib/active-tab-router.js';
import type { CardRef } from './card-stack.js';

const mockNavigate = vi.fn();
const mockBack = vi.fn();
const mockForward = vi.fn();
const mockUnsub = vi.fn();
const mockSubscribe = vi.fn(() => mockUnsub);
const mockRouter = {
  state: {
    location: {
      pathname: '/tasks',
      searchStr: '?view=list',
      search: { view: 'list' },
      hash: '#top',
    },
  },
  navigate: mockNavigate,
  subscribe: mockSubscribe,
  history: { back: mockBack, forward: mockForward },
};

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => mockRouter,
}));

const stopFns = {
  jitter: vi.fn(),
  attention: vi.fn(),
  modal: vi.fn(),
  prefs: vi.fn(),
};
vi.mock('./layout-jitter-logger.js', () => ({ startLayoutJitterLogger: () => stopFns.jitter }));
vi.mock('../../shared/attention/attention-store.js', () => ({
  startAttentionTracking: () => stopFns.attention,
}));
vi.mock('../../shared/attention/modal-layers.js', () => ({
  startModalLayerTracking: () => stopFns.modal,
}));
vi.mock('../../shared/preferences/ui-prefs-sync.js', () => ({
  startPreferencesSync: () => stopFns.prefs,
}));
vi.mock('../../shared/chat/chat-drafts-session.js', () => ({ startChatDraftsSession: vi.fn() }));
vi.mock('../../shared/views/views-session.js', () => ({ startViewsSession: vi.fn() }));
vi.mock('../../features/search/model/search-session.js', () => ({ startSearchSession: vi.fn() }));
vi.mock('../../features/notifications/model/notifications-session.js', () => ({
  startNotificationsSession: vi.fn(),
}));
vi.mock('./module-warmup.js', () => ({ startModuleWarmup: () => Promise.resolve() }));
vi.mock('../../shared/lib/web-push.js', () => ({ syncExistingWebPush: () => Promise.resolve() }));

import {
  useAppShellSessionEffects,
  useRegisterBrowserActiveTabAdapter,
} from './use-browser-shell-adapter.js';

function Harness({
  cardStack,
  openCard,
  openCards,
  replaceTopCard,
}: {
  cardStack: readonly CardRef[];
  openCard: (ref: CardRef) => void;
  openCards: (refs: readonly CardRef[]) => void;
  replaceTopCard: (ref: CardRef) => void;
}) {
  useRegisterBrowserActiveTabAdapter({ cardStack, openCard, openCards, replaceTopCard });
  useAppShellSessionEffects();
  const loc = useActiveTabLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.searchStr}${loc.hash}`}</div>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('use-browser-shell-adapter (#1992)', () => {
  it('проксирует все методы active-tab-router в браузерный router и снимает службы при unmount', () => {
    const openCard = vi.fn();
    const openCards = vi.fn();
    const replaceTopCard = vi.fn();

    const { getByTestId, rerender, unmount } = render(
      <Harness
        cardStack={[]}
        openCard={openCard}
        openCards={openCards}
        replaceTopCard={replaceTopCard}
      />,
    );

    expect(getActiveTabRouter()).toBe(mockRouter);
    expect(getActiveTabHref()).toBe('/tasks?view=list');
    expect(getByTestId('loc').textContent).toBe('/tasks?view=list#top');

    act(() => {
      navigateActiveTab({ to: '/letters' });
      openActiveTabCard({ kind: 'task', id: 't-1' });
      openActiveTabCards([{ kind: 'project', id: 'p-1' }]);
      replaceTopActiveTabCard({ kind: 'letter', id: 'l-1' });
      openActiveTabMessengerCard('c-1', 'th-1');
      backActiveTab();
      forwardActiveTab();
    });

    expect(mockNavigate).toHaveBeenCalledWith({ to: '/letters' });
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: 't-1' }, undefined);
    expect(openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-1' });
    expect(openCards).toHaveBeenCalledWith([{ kind: 'project', id: 'p-1' }]);
    expect(replaceTopCard).toHaveBeenCalledWith({ kind: 'letter', id: 'l-1' });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockForward).toHaveBeenCalledTimes(1);

    // Если верхняя карточка — мессенджер, openActiveTabMessengerCard подменяет её через replaceTopCard.
    rerender(
      <Harness
        cardStack={[{ kind: 'messenger', id: 'c-1' }]}
        openCard={openCard}
        openCards={openCards}
        replaceTopCard={replaceTopCard}
      />,
    );
    act(() => {
      openActiveTabMessengerCard('c-2', null);
    });
    expect(replaceTopCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-2' });

    unmount();
    expect(stopFns.jitter).toHaveBeenCalledTimes(1);
    expect(stopFns.attention).toHaveBeenCalledTimes(1);
    expect(stopFns.modal).toHaveBeenCalledTimes(1);
    expect(stopFns.prefs).toHaveBeenCalledTimes(1);
  });
});
