// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { registerTabBridge } from '../../../shared/lib/tab-bridge.js';
import { usePortalTabsStore } from '../model/tabs-store.js';
import { TabsStrip } from './tabs-strip.js';

let unregisterBridge: (() => void) | null = null;

beforeEach(() => {
  window.localStorage.clear();
  unregisterBridge = registerTabBridge({
    openInNewTab: (url, opts) => {
      usePortalTabsStore.getState().openTab(url, opts);
    },
    openOrFocusFileTab: (url, opts) => {
      usePortalTabsStore.getState().openOrFocusTab(url, opts);
    },
    openConversationFromPush: () => {},
    openExternalPortalUrl: () => {},
    setTabTitle: (tabId, title) => usePortalTabsStore.getState().setTabTitle(tabId, title),
    requestCloseTab: (tabId) => usePortalTabsStore.getState().closeTab(tabId),
    requestReloadActiveTab: () => {},
  });
  usePortalTabsStore.setState({
    tabs: [
      { id: 'pin', url: '/home', pinned: true },
      { id: 'a', url: '/tasks?view=kanban', pinned: false },
      { id: 'b', url: '/letters', pinned: false, title: 'Чат·Иван' },
    ],
    activeId: 'a',
    histories: {
      pin: { entries: ['/home'], index: 0 },
      a: { entries: ['/tasks?view=kanban'], index: 0 },
      b: { entries: ['/letters'], index: 0 },
    },
    mountedIds: ['a'],
    lastActiveAt: { a: 1000 },
    reloadNonce: {},
  });
});

afterEach(() => {
  cleanup();
  unregisterBridge?.();
  unregisterBridge = null;
  window.localStorage.clear();
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    histories: {},
    mountedIds: [],
    lastActiveAt: {},
    reloadNonce: {},
  });
});

describe('TabsStrip (#1038)', () => {
  it('рисует вкладки: активная выделена, у закреплённой нет заголовка', () => {
    const { getByRole, queryByText, getByText } = render(<TabsStrip />);
    const active = getByRole('tab', { selected: true });
    expect(active.getAttribute('title')).toBe('Задачи');
    // Закреплённая — только иконка: текста заголовка нет (метка в title).
    const pinned = getByRole('tab', { name: /главная/i });
    expect(pinned.getAttribute('draggable')).toBe('false');
    expect(queryByText('Главная')).toBeNull();
    // Сессионный заголовок перекрывает метку модуля.
    expect(getByText('Чат·Иван')).toBeTruthy();
  });

  it('✕ закрывает вкладку; сосед слева становится активной', () => {
    const { getAllByRole } = render(<TabsStrip />);
    const closeButtons = getAllByRole('button', { name: 'Закрыть вкладку' });
    // ✕ только у незакреплённых (2); у закреплённой — закрытие через ПКМ-меню.
    expect(closeButtons).toHaveLength(2);
    fireEvent.click(closeButtons[0]!); // вкладка a — активная
    const state = usePortalTabsStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(['pin', 'b']);
    expect(state.activeId).toBe('pin'); // сосед слева
  });

  it('средний клик закрывает вкладку', () => {
    const { getAllByRole } = render(<TabsStrip />);
    const target = getAllByRole('tab').find(
      (el) => el.getAttribute('title') === 'Чат·Иван',
    ) as HTMLElement;
    fireEvent.mouseDown(target, { button: 1 });
    fireEvent(target, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    expect(usePortalTabsStore.getState().tabs.map((t) => t.id)).toEqual(['pin', 'a']);
  });

  it('«+» открывает новую вкладку «/home» и активирует её', () => {
    const { getByRole } = render(<TabsStrip />);
    fireEvent.click(getByRole('button', { name: 'Новая вкладка' }));
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(4);
    expect(state.tabs.at(-1)?.url).toBe('/home');
    expect(state.activeId).toBe(state.tabs.at(-1)?.id);
  });

  it('клик по вкладке — switchTab и монтирует вкладку', () => {
    const { getByText } = render(<TabsStrip />);
    fireEvent.click(getByText('Чат·Иван'));
    const state = usePortalTabsStore.getState();
    expect(state.activeId).toBe('b');
    expect(state.mountedIds).toContain('b');
  });
});

describe('TabsStrip — переполнение на небольших мониторах (#1083)', () => {
  function stubGeometry(scrollWidth: number, clientWidth: number): () => void {
    const pick = (el: Element, value: number) => (el.hasAttribute('data-portal-tabs') ? value : 0);
    const sw = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (
      this: Element,
    ) {
      return pick(this, scrollWidth);
    });
    const cw = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: Element,
    ) {
      return pick(this, clientWidth);
    });
    return () => {
      sw.mockRestore();
      cw.mockRestore();
    };
  }

  it('всё помещается — стрелок нет, «+» на месте', () => {
    const { queryByLabelText, getByLabelText } = render(<TabsStrip />);
    expect(queryByLabelText(ui.desktop.tabScrollLeft)).toBeNull();
    expect(queryByLabelText(ui.desktop.tabScrollRight)).toBeNull();
    expect(getByLabelText(ui.desktop.tabNew)).toBeTruthy();
  });

  it('не помещается — стрелки: левая гаснет у начала, правая листает на экран', () => {
    const restore = stubGeometry(1000, 300);
    try {
      const { getByLabelText, getByRole } = render(<TabsStrip />);
      const scroller = getByRole('tablist');
      const scrollBy = vi.fn();
      Object.assign(scroller, { scrollBy });

      expect((getByLabelText(ui.desktop.tabScrollLeft) as HTMLButtonElement).disabled).toBe(true);
      const right = getByLabelText(ui.desktop.tabScrollRight) as HTMLButtonElement;
      expect(right.disabled).toBe(false);
      fireEvent.click(right);
      expect(scrollBy).toHaveBeenCalledWith({ left: 240, behavior: 'smooth' });
    } finally {
      restore();
    }
  });

  it('колесо мыши листает полосу по горизонтали', () => {
    const restore = stubGeometry(1000, 300);
    try {
      const { getByRole } = render(<TabsStrip />);
      const scroller = getByRole('tablist');
      let left = 0;
      Object.defineProperty(scroller, 'scrollLeft', {
        configurable: true,
        get: () => left,
        set: (value: number) => {
          left = value;
        },
      });

      fireEvent.wheel(scroller, { deltaY: 120 });

      expect(left).toBe(120);
    } finally {
      restore();
    }
  });
});

describe('TabsStrip — докрутка активной вкладки (#1083)', () => {
  it('активная за правым краем докручивается в координатах контента скроллера', () => {
    const rect = (left: number, width: number) =>
      ({
        left,
        width,
        right: left + width,
        top: 0,
        bottom: 0,
        height: 0,
        x: left,
        y: 0,
      }) as DOMRect;
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.hasAttribute('data-portal-tabs')) return rect(100, 300);
      return (this as HTMLElement).dataset?.tabId === 'b' ? rect(450, 100) : rect(0, 0);
    });
    const cw = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: Element,
    ) {
      return this.hasAttribute('data-portal-tabs') ? 300 : 0;
    });
    let left = 0;
    const get = vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(() => left);
    const set = vi
      .spyOn(Element.prototype, 'scrollLeft', 'set')
      .mockImplementation((value: number) => {
        left = value;
      });
    try {
      usePortalTabsStore.setState({ activeId: 'b' });
      render(<TabsStrip />);
      // Вкладка с 350 по 450 в контенте; видно 0..300 → докрутка до 150.
      expect(left).toBe(150);
    } finally {
      box.mockRestore();
      cw.mockRestore();
      get.mockRestore();
      set.mockRestore();
    }
  });

  it('вкладка документа /files/<id> показывает запасной заголовок «Документ» или имя файла (#2012)', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 'f1', url: '/files/doc-1', pinned: false },
        { id: 'f2', url: '/files/doc-2', pinned: false, title: 'Акт.pdf' },
      ],
      activeId: 'f1',
      histories: {
        f1: { entries: ['/files/doc-1'], index: 0 },
        f2: { entries: ['/files/doc-2'], index: 0 },
      },
    });
    const { getByText } = render(<TabsStrip />);
    expect(getByText(ui.files.documentTabFallback)).toBeTruthy();
    expect(getByText('Акт.pdf')).toBeTruthy();
  });
});
