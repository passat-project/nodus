// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ChatMessage } from '@nodus/contracts';

import { resetAttentionForTests, setShellFocused } from '../attention/attention-store.js';
import { useUnreadDivider } from './use-unread-divider.js';
import type { RefObject } from 'react';

/**
 * Плашка «Непрочитанные сообщения» (#845): в покое статична (прочтение,
 * входящие, своя отправка её не двигают), а на ЖИВУЮ границу переставляется
 * только по `syncToLive` — в момент анимации прокрутки кнопкой «вниз».
 */

const ME = 'me';

const msg = (seq: number, authorId = 'other'): ChatMessage =>
  ({ id: `m-${seq}`, seq, deletedAt: null, author: { id: authorId } }) as ChatMessage;

interface Props {
  items: ChatMessage[];
  unreadCount: number;
  serverReadSeq: number | null;
  localReadSeq: number | null;
}

function renderDivider(initial: Props) {
  return renderHook((props: Props) => useUnreadDivider({ ...props, meId: ME }), {
    initialProps: initial,
  });
}

describe('useUnreadDivider', () => {
  beforeEach(() => {
    // В jsdom по умолчанию lastInputAt=0; для проверок активного чата выставляем активное внимание.
    resetAttentionForTests();
  });

  it('открытие с непрочитанными: плашка над первым сообщением после серверного знака', () => {
    const { result } = renderDivider({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 3,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('открытие без непрочитанных: плашки нет, и новые сообщения её не создают', () => {
    const { result, rerender } = renderDivider({
      items: [msg(1)],
      unreadCount: 0,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBeNull();
    rerender({
      items: [msg(1), msg(2)],
      unreadCount: 1,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBeNull();
  });

  it('в покое плашка статична: живые знаки/сообщения её не двигают', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 3,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBe('m-2');
    // Прочитал первую пачку, пришли новые, рефеч списка догнал.
    rerender({
      items: [msg(2), msg(3), msg(4), msg(5), msg(6)],
      unreadCount: 2,
      serverReadSeq: 4,
      localReadSeq: 4,
    });
    expect(result.current.dividerId).toBe('m-2');
    // Своя отправка в ленте тоже ничего не трогает.
    rerender({
      items: [msg(2), msg(3), msg(4), msg(5), msg(6), msg(7, ME)],
      unreadCount: 2,
      serverReadSeq: 4,
      localReadSeq: 5,
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('syncToLive переставляет плашку на живую границу (локальный знак впереди серверного)', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3), msg(4), msg(5)],
      unreadCount: 4,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    rerender({
      items: [msg(2), msg(3), msg(4), msg(5)],
      unreadCount: 2,
      serverReadSeq: 2,
      localReadSeq: 3,
    });
    act(() => {
      result.current.syncToLive();
    });
    expect(result.current.dividerId).toBe('m-4'); // max(2, 3) = 3 → первое после
  });

  it('syncToLive при полностью прочитанном убирает плашку', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3)],
      unreadCount: 2,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    rerender({ items: [msg(2), msg(3)], unreadCount: 0, serverReadSeq: 3, localReadSeq: 3 });
    act(() => {
      result.current.syncToLive();
    });
    expect(result.current.dividerId).toBeNull();
  });

  it('syncToLive при появившихся непрочитанных ставит плашку на их границу', () => {
    const { result, rerender } = renderDivider({
      items: [msg(1)],
      unreadCount: 0,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    rerender({
      items: [msg(1), msg(2), msg(3)],
      unreadCount: 2,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    act(() => {
      result.current.syncToLive();
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('openReadSeq — снимок маунта для якоря ленты', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 3,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    rerender({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 2,
      serverReadSeq: 2,
      localReadSeq: 2,
    });
    expect(result.current.openReadSeq).toBe(1);
    expect(result.current.dividerId).toBe('m-2'); // плашка ещё не двигалась
  });

  it('заблаговременная постановка плашки за нижним краем при прокрутке вверх (#1460)', () => {
    const viewport = document.createElement('div');
    // Прокручено вверх: scrollHeight=2000, scrollTop=400, clientHeight=600 (до низа 1000px > 32px).
    Object.defineProperties(viewport, {
      scrollHeight: { value: 2000, configurable: true },
      scrollTop: { value: 400, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, left: 0, right: 400, width: 400, height: 600 }) as DOMRect;
    const row2 = document.createElement('div');
    row2.dataset.messageId = 'm-2';
    // Строка ниже нижней кромки вьюпорта (top 650 >= bottom 600).
    row2.getBoundingClientRect = () =>
      ({ top: 650, bottom: 700, left: 0, right: 400, width: 400, height: 50 }) as DOMRect;
    viewport.appendChild(row2);
    const viewportRef: RefObject<HTMLElement | null> = { current: viewport };

    const { result, rerender } = renderHook(
      (props: Props) => useUnreadDivider({ ...props, meId: ME, viewportRef }),
      {
        initialProps: {
          items: [msg(1)],
          unreadCount: 0,
          serverReadSeq: 1,
          localReadSeq: null,
        },
      },
    );
    expect(result.current.dividerId).toBeNull();

    // Пришло новое сообщение ниже видимой области — плашка сразу ставится на него.
    rerender({
      items: [msg(1), msg(2)],
      unreadCount: 1,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('виртуализированный хвост вне DOM тоже получает плашку при прокрутке вверх (#1460)', () => {
    const viewport = document.createElement('div');
    Object.defineProperties(viewport, {
      scrollHeight: { value: 3000, configurable: true },
      scrollTop: { value: 100, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, left: 0, right: 400, width: 400, height: 600 }) as DOMRect;
    // В DOM смонтирован только старый ряд m-1 (m-2 за пределами окна ленты ниже).
    const row1 = document.createElement('div');
    row1.dataset.messageId = 'm-1';
    viewport.appendChild(row1);
    const viewportRef: RefObject<HTMLElement | null> = { current: viewport };

    const { result, rerender } = renderHook(
      (props: Props) => useUnreadDivider({ ...props, meId: ME, viewportRef }),
      {
        initialProps: {
          items: [msg(1)],
          unreadCount: 0,
          serverReadSeq: 1,
          localReadSeq: null,
        },
      },
    );
    rerender({
      items: [msg(1), msg(2)],
      unreadCount: 1,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('если пользователь у низа или строка видна — плашка не появляется в покое (#845/#1460)', () => {
    const viewport = document.createElement('div');
    Object.defineProperties(viewport, {
      scrollHeight: { value: 600, configurable: true },
      scrollTop: { value: 0, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, left: 0, right: 400, width: 400, height: 600 }) as DOMRect;
    const row2 = document.createElement('div');
    row2.dataset.messageId = 'm-2';
    row2.getBoundingClientRect = () =>
      ({ top: 500, bottom: 550, left: 0, right: 400, width: 400, height: 50 }) as DOMRect;
    viewport.appendChild(row2);
    const viewportRef: RefObject<HTMLElement | null> = { current: viewport };

    const { result, rerender } = renderHook(
      (props: Props) => useUnreadDivider({ ...props, meId: ME, viewportRef }),
      {
        initialProps: {
          items: [msg(1)],
          unreadCount: 0,
          serverReadSeq: 1,
          localReadSeq: null,
        },
      },
    );
    rerender({
      items: [msg(1), msg(2)],
      unreadCount: 1,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBeNull();
  });

  it('существующая плашка остаётся статичной при потере фокуса, простое и новых сообщениях (#845, #1611)', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3)],
      unreadCount: 2,
      serverReadSeq: 1,
      localReadSeq: null,
    });
    expect(result.current.dividerId).toBe('m-2');

    // Пользователь прочитал m-2 и m-3 — плашка остаётся статичной.
    rerender({
      items: [msg(2), msg(3)],
      unreadCount: 0,
      serverReadSeq: 3,
      localReadSeq: 3,
    });
    expect(result.current.dividerId).toBe('m-2');

    // Увёл фокус в другое окно (или свернул) — плашка НЕ пропадает и не дёргает ленту.
    act(() => {
      setShellFocused(false);
    });
    expect(result.current.dividerId).toBe('m-2');

    // Пришли новые сообщения при открытом чате — стоящая на экране плашка всё равно не прыгает.
    rerender({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 1,
      serverReadSeq: 3,
      localReadSeq: 3,
    });
    expect(result.current.dividerId).toBe('m-2');
  });

  it('если плашки не было, в свёрнутом/неактивном окне она появляется над первым новым непрочитанным (#1569)', () => {
    const { result, rerender } = renderDivider({
      items: [msg(2), msg(3)],
      unreadCount: 0,
      serverReadSeq: 3,
      localReadSeq: 3,
    });
    expect(result.current.dividerId).toBeNull();

    act(() => {
      setShellFocused(false);
    });

    // В свёрнутом окне пришли новые сообщения m-4 и m-5 — плашка встаёт над m-4
    // и удерживается на нём при дальнейшем росте пачки.
    rerender({
      items: [msg(2), msg(3), msg(4)],
      unreadCount: 1,
      serverReadSeq: 3,
      localReadSeq: 3,
    });
    expect(result.current.dividerId).toBe('m-4');

    rerender({
      items: [msg(2), msg(3), msg(4), msg(5)],
      unreadCount: 2,
      serverReadSeq: 3,
      localReadSeq: 3,
    });
    expect(result.current.dividerId).toBe('m-4');
  });
});
