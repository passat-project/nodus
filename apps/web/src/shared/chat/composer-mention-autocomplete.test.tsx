// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: apiMock, apiUpload: vi.fn() }));

import { ui } from '@nodus/contracts';

import { ChatComposer } from './chat-composer.js';
import { useChatDrafts } from './chat-drafts.js';
import { MentionAutocompletePanel } from './composer-mention-autocomplete.js';
import type { MentionCandidate } from './composer-mentions.js';

/** Автокомплит @упоминаний композера (#176): «@» открывает панель над полем,
 *  Enter вставляет токен @[ФИО](user:id) + пробел, Esc гасит панель без
 *  потери текста. Источники: участники (первая страница) + справочник. */

const CONV = '33333333-3333-4333-8333-333333333333';
const USER_A = '11111111-1111-4111-8111-111111111111';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

function userPage() {
  return {
    items: [
      {
        id: USER_A,
        displayName: 'Анна Первая',
        status: 'active',
        avatarUrl: null,
        positionName: 'ГИП',
        departmentName: 'Изыскания',
        email: 'anna@nodus.local',
        managerId: null,
        departmentId: null,
      },
    ],
    nextCursor: null,
  };
}

function mountComposer(onSubmit: (submit: { text: string }) => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  apiMock.mockImplementation((url: string) => {
    if (String(url).includes('/members')) {
      return Promise.resolve({
        items: [
          {
            user: { id: USER_A, displayName: 'Анна Первая', avatarUrl: null },
            role: 'member',
            joinedAt: '2026-01-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      });
    }
    return Promise.resolve(userPage());
  });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ChatComposer, {
        placeholder: 'Поле',
        focusId: `conversation:${CONV}`,
        conversationId: CONV,
        formattingEnabled: false,
        onSubmit,
      }),
    ),
  );
}

afterEach(() => {
  cleanup();
  useChatDrafts.getState().clear?.(`conversation:${CONV}`);
  useChatDrafts.setState({ drafts: {} });
});

describe('автокомплит @упоминаний (#176)', () => {
  it('состав участников префетчится при открытии беседы, не в момент «@» (#844)', async () => {
    apiMock.mockClear();
    mountComposer();
    // К первому «@» участники уже в кэше — нет кадра с одиноким «Все».
    await waitFor(() =>
      expect(apiMock.mock.calls.some(([url]) => String(url).includes('/members'))).toBe(true),
    );
  });

  it('«@» открывает панель, Enter вставляет токен с полным ФИО и пробелом', async () => {
    const view = mountComposer();
    const field = view.container.querySelector('textarea')!;
    // Запрос «ан» фильтрует и «Все» (не матчится), и оставляет Анну первой.
    fireEvent.change(field, { target: { value: 'спросим @ан' } });
    field.setSelectionRange(11, 11);
    fireEvent.keyUp(field, { key: 'н' });

    const option = await waitFor(() => {
      // Панель — портал в body (#844), не в контейнере рендера.
      const el = document.querySelector<HTMLElement>('[role="option"]');
      if (!el) throw new Error('option not rendered');
      expect(el.textContent).toContain('Анна Первая');
      return el;
    });

    fireEvent.keyDown(field, { key: 'Enter' });
    expect(option).toBeTruthy();

    await waitFor(() => {
      const draft = useChatDrafts.getState().drafts[`conversation:${CONV}`];
      // #228: в поле ВИДИМЫЙ текст (имя без @) + реестр; wire — на отправке.
      expect(draft?.text).toBe('спросим Анна Первая ');
      expect(draft?.mentions).toEqual([{ start: 8, end: 19, id: USER_A, label: 'Анна Первая' }]);
    });
  });

  it('Esc гасит панель, текст не теряется; Enter после Esc — обычная отправка', async () => {
    const view = mountComposer();
    const field = view.container.querySelector('textarea')!;
    fireEvent.change(field, { target: { value: 'привет @ан' } });
    field.setSelectionRange(11, 11);
    fireEvent.keyUp(field, { key: 'н' });

    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeTruthy();
    });
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeNull();
    });

    // Enter больше не выбирает кандидата — отправка (canSubmit: текст есть).
    const submitted: string[] = [];
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(ChatComposer, {
          placeholder: 'Поле',
          focusId: `conversation:${CONV}`,
          conversationId: CONV,
          formattingEnabled: false,
          onSubmit: (s: { text: string }) => submitted.push(s.text),
        }),
      ),
    );
    const field2 = view.container.querySelector('textarea')!;
    fireEvent.keyDown(field2, { key: 'Enter' });
    expect(submitted).toEqual(['привет @ан']);
  });

  it('модифицированный Enter при открытой панели — перенос строки, кандидат не выбирается (#777)', async () => {
    const onSubmit = vi.fn();
    const view = mountComposer(onSubmit);
    const field = view.container.querySelector('textarea')!;
    fireEvent.change(field, { target: { value: 'привет @ан' } });
    field.setSelectionRange(11, 11);
    fireEvent.keyUp(field, { key: 'н' });

    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeTruthy();
    });
    field.setSelectionRange(11, 11);

    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });

    const draft = useChatDrafts.getState().drafts[`conversation:${CONV}`];
    expect(draft?.text).toBe('привет @ан\n');
    expect(draft?.mentions).toEqual([]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('после Esc, стирания триггера и повторного «@» в той же позиции панель открывается снова (#2085)', async () => {
    const view = mountComposer();
    const field = view.container.querySelector('textarea')!;
    fireEvent.change(field, { target: { value: '@ан' } });
    field.setSelectionRange(3, 3);
    fireEvent.keyUp(field, { key: 'н' });

    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeTruthy();
    });
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeNull();
    });

    // Стираем текст и снова набираем «@ан» с самого начала (start === 0).
    fireEvent.change(field, { target: { value: '' } });
    field.setSelectionRange(0, 0);
    fireEvent.keyUp(field, { key: 'Backspace' });

    fireEvent.change(field, { target: { value: '@ан' } });
    field.setSelectionRange(3, 3);
    fireEvent.keyUp(field, { key: 'н' });

    await waitFor(() => {
      expect(document.querySelector('[role="option"]')).toBeTruthy();
    });
  });

  it('при пустом «@» участники сразу показываются с должностями и при вводе/стирании букв должность не пропадает (#2085)', async () => {
    const view = mountComposer();
    const field = view.container.querySelector('textarea')!;

    fireEvent.change(field, { target: { value: '@' } });
    field.setSelectionRange(1, 1);
    fireEvent.keyUp(field, { key: '@' });

    // Участник Анна сразу имеет должность из общего кэша справочника уже на пустом «@».
    await waitFor(() => {
      const positions = [...document.querySelectorAll('[data-mention-position]')].map(
        (el) => el.textContent,
      );
      expect(positions).toContain('ГИП');
    });

    // При наборе букв и обратном стирании до «@» должность остаётся без мигания.
    fireEvent.change(field, { target: { value: '@Ан' } });
    field.setSelectionRange(3, 3);
    fireEvent.keyUp(field, { key: 'н' });
    expect(
      [...document.querySelectorAll('[data-mention-position]')].map((el) => el.textContent),
    ).toContain('ГИП');

    fireEvent.change(field, { target: { value: '@' } });
    field.setSelectionRange(1, 1);
    fireEvent.keyUp(field, { key: 'Backspace' });
    expect(
      [...document.querySelectorAll('[data-mention-position]')].map((el) => el.textContent),
    ).toContain('ГИП');
  });
});

describe('MentionAutocompletePanel — двухстрочная вёрстка ровной высоты (#2085)', () => {
  const candidates: MentionCandidate[] = [
    {
      id: 'all',
      displayName: ui.chat.mentionAllLabel,
      positionName: ui.chat.mentionAllNote,
      departmentName: null,
      avatarUrl: null,
      inConversation: true,
      isAll: true,
    },
    {
      id: 'user-outside',
      displayName: 'Шайдер Александра',
      positionName: 'Заместитель директора по финансам и экономическому планированию',
      departmentName: 'Финансовый отдел',
      avatarUrl: null,
      inConversation: false,
    },
    {
      id: 'user-inside',
      displayName: 'Шайтор Екатерина',
      positionName: 'Главный специалист',
      departmentName: null,
      avatarUrl: null,
      inConversation: true,
    },
    {
      id: 'user-pending',
      displayName: 'Иванов Пётр',
      positionName: null,
      departmentName: null,
      avatarUrl: null,
      inConversation: false,
      membershipPending: true,
    },
  ];

  it('выводит полное имя без truncate, должность одной строкой с truncate и title снизу, а бейдж «не в беседе» — справа на линии имени', () => {
    const onHover = vi.fn();
    const onPick = vi.fn();
    render(
      createElement(MentionAutocompletePanel, {
        candidates,
        active: 1,
        onHover,
        onPick,
      }),
    );

    const options = document.querySelectorAll<HTMLElement>('[role="option"]');
    expect(options).toHaveLength(4);

    // Активный кандидат вне беседы с длинной должностью.
    const outside = options[1]!;
    expect(outside.getAttribute('aria-selected')).toBe('true');
    expect(outside.className).toContain('items-center');
    const outsideName = outside.querySelector<HTMLElement>('[data-mention-name]')!;
    const outsidePosition = outside.querySelector<HTMLElement>('[data-mention-position]')!;
    const outsideBadge = outside.querySelector<HTMLElement>('[data-mention-not-in-chat]')!;

    expect(outsideName.textContent).toBe('Шайдер Александра');
    expect(outsideName.className).not.toContain('truncate');
    expect(outsideName.className).toContain('break-words');

    expect(outsidePosition.textContent).toBe(
      'Заместитель директора по финансам и экономическому планированию',
    );
    expect(outsidePosition.className).toContain('truncate');
    expect(outsidePosition.getAttribute('title')).toBe(
      'Заместитель директора по финансам и экономическому планированию',
    );

    expect(outsideBadge.textContent).toBe(ui.chat.mentionNotInConversation);
    expect(outsideBadge.className).toContain('whitespace-nowrap');
    // Имя и бейдж лежат в одной верхней строке, а должность — отдельным блоком под ней.
    expect(outsideBadge.parentElement).toBe(outsideName.parentElement);
    expect(outsidePosition.parentElement).not.toBe(outsideName.parentElement);

    // Участник беседы и кандидат в pending не получают бейдж «не в беседе».
    const inside = options[2]!;
    expect(inside.querySelector('[data-mention-not-in-chat]')).toBeNull();
    expect(inside.querySelector('[data-mention-position]')?.textContent).toBe('Главный специалист');

    const pending = options[3]!;
    expect(pending.querySelector('[data-mention-not-in-chat]')).toBeNull();
    expect(pending.querySelector('[data-mention-position]')).toBeNull();
    expect(pending.className).toContain('items-center');
    // Все строки (с должностью и без) держат единую минимальную высоту без прыжков Δh = 0.
    expect(outside.className).toContain('min-h-[2.75rem]');
    expect(pending.className).toContain('min-h-[2.75rem]');

    // Спец-кандидат «Все» выводит пояснение под именем.
    const allOption = options[0]!;
    expect(allOption.querySelector('[data-mention-name]')?.textContent).toBe(
      ui.chat.mentionAllLabel,
    );
    expect(allOption.querySelector('[data-mention-position]')?.textContent).toBe(
      ui.chat.mentionAllNote,
    );
    expect(allOption.querySelector('[data-mention-not-in-chat]')).toBeNull();

    // Наведение и выбор мышью работают без перехвата фокуса.
    fireEvent.mouseMove(inside);
    expect(onHover).toHaveBeenCalledWith(2);
    fireEvent.mouseDown(inside);
    expect(onPick).toHaveBeenCalledWith(2);
  });
});
