// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useLetterChatPanel } from './use-letter-chat-panel.js';

/** Состояние панели «О чате» и поиска в карточке письма (#1846). */
afterEach(cleanup);

function useHarness({
  letterId = 'l-1',
  conversationId = 'c-1' as string | null,
  chatActive = true,
  initialOpen = false,
  onSetOpen,
}: {
  letterId?: string;
  conversationId?: string | null;
  chatActive?: boolean;
  initialOpen?: boolean;
  onSetOpen?: (open: boolean) => void;
}) {
  const [panelOpen, setPanelOpenState] = useState(initialOpen);
  const setPanelOpen = (next: boolean) => {
    onSetOpen?.(next);
    setPanelOpenState(next);
  };
  return useLetterChatPanel(letterId, conversationId, chatActive, { panelOpen, setPanelOpen });
}

describe('useLetterChatPanel (#1846)', () => {
  it('standalone-поиск резервирует колонку solver, закрытие не дёргает setPanelOpen(false) вхолостую', () => {
    const onSetOpen = vi.fn();
    const { result } = renderHook(() => useHarness({ initialOpen: false, onSetOpen }));

    expect(result.current.requested).toBe(false);
    expect(result.current.sideTabsProps.searchOpen).toBe(false);

    act(() => result.current.sideTabsProps.onSearchOpen());
    expect(result.current.requested).toBe(true);
    expect(result.current.sideTabsProps.searchOpen).toBe(true);
    expect(result.current.sidePanelProps(true)).toMatchObject({ open: false, view: 'search' });
    // Если solver не вместил колонку, вид панели сбрасывается на 'files'.
    expect(result.current.sidePanelProps(false)).toMatchObject({ open: false, view: 'files' });

    act(() => result.current.sidePanelProps(true).onClose());
    expect(result.current.requested).toBe(false);
    expect(result.current.sideTabsProps.searchOpen).toBe(false);
    expect(onSetOpen).not.toHaveBeenCalled();
  });

  it('тоггл «О чате» из поиска открывает файлы, а смена письма или вкладки сбрасывает поиск', () => {
    const { result, rerender } = renderHook(
      (props: { letterId: string; conversationId: string | null; chatActive: boolean }) =>
        useHarness(props),
      {
        initialProps: {
          letterId: 'l-1',
          conversationId: 'c-1' as string | null,
          chatActive: true,
        },
      },
    );

    act(() => result.current.sideTabsProps.onSearchOpen());
    expect(result.current.sideTabsProps.searchOpen).toBe(true);

    // Тоггл «О чате» из standalone-поиска открывает базовую панель файлов.
    act(() => result.current.sideTabsProps.onPanelToggle());
    expect(result.current.sideTabsProps.panelOpen).toBe(true);
    expect(result.current.sideTabsProps.searchOpen).toBe(false);
    expect(result.current.sidePanelProps(true)).toMatchObject({ open: true, view: 'files' });

    // Поиск поверх открытой панели + «назад» возвращает к файлам.
    act(() => result.current.sideTabsProps.onSearchOpen());
    expect(result.current.sidePanelProps(true)).toMatchObject({ open: true, view: 'search' });
    act(() => result.current.sidePanelProps(true).onSearchBack());
    expect(result.current.sidePanelProps(true)).toMatchObject({ open: true, view: 'files' });

    // Смена письма сбрасывает поиск.
    act(() => result.current.sideTabsProps.onSearchOpen());
    rerender({ letterId: 'l-2', conversationId: 'c-2', chatActive: true });
    expect(result.current.sideTabsProps.searchOpen).toBe(false);

    // Уход с вкладки «Чат» прячет панель и сбрасывает поиск; у не-участника requested=false.
    act(() => result.current.sideTabsProps.onSearchOpen());
    rerender({ letterId: 'l-2', conversationId: 'c-2', chatActive: false });
    expect(result.current.requested).toBe(false);
    expect(result.current.sideTabsProps.searchOpen).toBe(false);

    rerender({ letterId: 'l-2', conversationId: null, chatActive: true });
    expect(result.current.requested).toBe(false);
  });
});
