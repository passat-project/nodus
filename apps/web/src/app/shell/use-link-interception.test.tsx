// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInNewTab } from '../../shared/lib/tab-bridge.js';
import type { CardRef } from './card-stack.js';
import { useLinkInterception } from './use-link-interception.js';

vi.mock('../../shared/lib/tab-bridge.js', () => ({
  openInNewTab: vi.fn(),
  openOrFocusTab: vi.fn(),
}));

/** Перехватчик ссылок (#644, #1126): в десктопе внешние/системные открываются
 *  мостом, адреса своего портала — внутри приложения (роутер, вкладка
 *  портала), внутренние карточки — стеком; в браузере внешние остаются
 *  штатными. */

const TASK = '11111111-1111-4111-8111-111111111111';
const CONV = '00000000-0000-4000-8000-000000000001';
const MESSAGE = `/chat/direct/${CONV}?message=25`;

function Probe({
  openCards,
  navigate,
}: {
  openCards: (refs: readonly CardRef[]) => void;
  navigate: (href: string) => void;
}) {
  useLinkInterception(openCards, navigate);
  return (
    <div>
      <a href="https://example.com/doc">внешняя</a>
      <a href={`?cards=task:${TASK}`}>задача</a>
      <a href="/projects">страница</a>
      <a href={MESSAGE}>сообщение</a>
      <a href="/login">вход</a>
      <a href="mailto:office@nodus.by">почта</a>
      <a href="#content">якорь</a>
      <a
        href="/projects"
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        внутренняя-стоп
      </a>
      <a
        href="https://example.com/chat"
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        внешняя-стоп
      </a>
      <a
        href="/company/kb/pages/11111111-1111-4111-8111-111111111111"
        data-link-handled="self"
        onClick={(e) => e.preventDefault()}
      >
        своя-ссылка
      </a>
    </div>
  );
}

function setDesktop(openExternal: (url: string) => Promise<void>): void {
  window.nodusDesktop = { openExternal } as never;
}

function mount() {
  const openCards = vi.fn();
  const navigate = vi.fn();
  render(<Probe openCards={openCards} navigate={navigate} />);
  return { openCards, navigate };
}

afterEach(() => {
  cleanup();
  delete window.nodusDesktop;
  vi.mocked(openInNewTab).mockReset();
});

describe('useLinkInterception', () => {
  it('десктоп: внешняя ссылка отменяет переход и уходит в системный браузер', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    const { openCards, navigate } = mount();

    expect(fireEvent.click(screen.getByText('внешняя'))).toBe(false);
    expect(openExternal).toHaveBeenCalledWith('https://example.com/doc');
    expect(openCards).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('десктоп: mailto — тоже системное приложение', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    mount();

    expect(fireEvent.click(screen.getByText('почта'))).toBe(false);
    expect(openExternal).toHaveBeenCalledWith('mailto:office@nodus.by');
  });

  it('десктоп: адрес своего портала — роутером, без браузера и новой вкладки (#1126)', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    const { navigate } = mount();

    expect(fireEvent.click(screen.getByText('страница'))).toBe(false);
    expect(navigate).toHaveBeenLastCalledWith('/projects');
    expect(fireEvent.click(screen.getByText('сообщение'))).toBe(false);
    expect(navigate).toHaveBeenLastCalledWith(MESSAGE);
    expect(openExternal).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();
  });

  it('десктоп: Ctrl/Cmd/Shift-клик по адресу портала — новая вкладка портала', () => {
    setDesktop(vi.fn(async () => undefined));
    const { navigate } = mount();

    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      expect(fireEvent.click(screen.getByText('страница'), modifier)).toBe(false);
    }
    expect(openInNewTab).toHaveBeenCalledTimes(3);
    expect(openInNewTab).toHaveBeenCalledWith('/projects');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('десктоп: средний клик по адресу портала — фоновая вкладка портала', () => {
    setDesktop(vi.fn(async () => undefined));
    const { navigate } = mount();

    const link = screen.getByText('сообщение');
    expect(fireEvent.mouseDown(link, { button: 1 })).toBe(false);
    const aux = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
    fireEvent(link, aux);
    expect(aux.defaultPrevented).toBe(true);
    expect(openInNewTab).toHaveBeenCalledExactlyOnceWith(MESSAGE, { focus: false });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('десктоп: адрес входа остаётся за браузером (ссылку открыли там, где вошли)', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    const { navigate } = mount();

    expect(fireEvent.click(screen.getByText('вход'))).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('карточка ?cards= открывается стеком в любом окружении', () => {
    const { openCards } = mount();

    expect(fireEvent.click(screen.getByText('задача'))).toBe(false);
    expect(openCards).toHaveBeenCalledWith([{ kind: 'task', id: TASK }]);
  });

  it('браузер: внешняя ссылка и адрес портала не отменяются — мост встретит их сам', () => {
    const { navigate } = mount();

    expect(fireEvent.click(screen.getByText('внешняя'))).toBe(true);
    expect(fireEvent.click(screen.getByText('страница'))).toBe(true);
    expect(fireEvent.click(screen.getByText('страница'), { ctrlKey: true })).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();
  });

  it('браузер: Ctrl-клик по карточке — намерение «новая вкладка», не отнимаем', () => {
    const { openCards } = mount();

    expect(fireEvent.click(screen.getByText('задача'), { ctrlKey: true })).toBe(true);
    expect(openCards).not.toHaveBeenCalled();
  });

  it('фрагменты (#) не перехватываются', () => {
    mount();

    expect(fireEvent.click(screen.getByText('якорь'))).toBe(true);
  });

  it('десктоп: ссылки с React stopPropagation() (UrlLink/RichTextView) всё равно перехватываются в capture-фазе', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    const { navigate } = mount();

    expect(fireEvent.click(screen.getByText('внутренняя-стоп'))).toBe(false);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/projects');
    expect(fireEvent.click(screen.getByText('внешняя-стоп'))).toBe(false);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/chat');
  });

  it('десктоп: self-handled ссылки (БЗ, чипы, ассистент) не перехватываются на обычном клике, но Ctrl/средний клик открывает вкладку', () => {
    setDesktop(vi.fn(async () => undefined));
    const { navigate } = mount();
    const selfLink = screen.getByText('своя-ссылка');

    expect(fireEvent.click(selfLink)).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();

    expect(fireEvent.click(selfLink, { ctrlKey: true })).toBe(false);
    expect(openInNewTab).toHaveBeenCalledWith(
      '/company/kb/pages/11111111-1111-4111-8111-111111111111',
    );
  });

  it('Alt+клик не перехватывается (остаётся нативным действием браузера/десктопа)', () => {
    const openExternal = vi.fn(async () => undefined);
    setDesktop(openExternal);
    const { navigate } = mount();

    expect(fireEvent.click(screen.getByText('внутренняя-стоп'), { altKey: true })).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();
  });
});
