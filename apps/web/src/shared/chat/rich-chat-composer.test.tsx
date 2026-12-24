// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: apiMock, apiUpload: vi.fn() }));

import { ui } from '@nodus/contracts';
import { ChatComposer } from './chat-composer.js';
import { useChatDrafts } from './chat-drafts.js';
import { focusComposerWhenFree } from './composer-focus.js';
import { useAttachSendDialog } from './dialog-stores.js';
import type { ComposerSubmit } from './composer-submit.js';

const CONV = '55555555-5555-4555-8555-555555555555';
const KEY = `conversation:${CONV}`;
const URGENT_POLICY = { remaining: 3, limit: 3, resetAt: null, groupMax: 20 };

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);
// Полифил геометрии для ProseMirror scrollToSelection в jsdom.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
}

function mountRichComposer(onSubmit: (submit: ComposerSubmit) => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ChatComposer, {
        placeholder: 'Написать сообщение…',
        focusId: KEY,
        conversationId: CONV,
        onSubmit,
      }),
    ),
  );
}

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    if (path === '/chat/urgent/policy') return Promise.resolve(URGENT_POLICY);
    if (String(path).includes('/members')) return Promise.resolve({ items: [], nextCursor: null });
    return Promise.resolve(undefined);
  });
  useChatDrafts.setState({ drafts: {} });
  // Окно вложений — глобальный стор: вставка файла в прошлом тесте оставляет
  // его открытым, а guard программной регистрации (#1305) уважает открытый
  // диалог и не отдаёт фокус новому композеру.
  useAttachSendDialog.getState().close();
  window.localStorage.removeItem('nodus-chat-toolbar-v1');
});

afterEach(() => {
  cleanup();
});

describe('ChatComposer — визуальный Tiptap v3 режим (#720)', () => {
  it('кнопка Aa раскрывает и скрывает полосу форматирования с сохранением в localStorage', async () => {
    mountRichComposer();

    expect(screen.queryByTestId('rt-toolbar-chat')).toBeNull();
    const toggleBtn = screen.getByRole('button', { name: ui.richText.toggleFormatting });
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggleBtn);
    await waitFor(() => expect(screen.getByTestId('rt-toolbar-chat')).toBeTruthy());
    expect(window.localStorage.getItem('nodus-chat-toolbar-v1')).toBe('1');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggleBtn);
    await waitFor(() => expect(screen.queryByTestId('rt-toolbar-chat')).toBeNull());
    expect(window.localStorage.getItem('nodus-chat-toolbar-v1')).toBe('0');
  });

  it('отправляет сообщение из черновика с расширенным Markdown и textFormat="markdown"', async () => {
    const onSubmit = vi.fn();
    useChatDrafts.getState().setText(KEY, '**Важно** ++проверить++ {c:red}срочно{/c}');
    mountRichComposer(onSubmit);

    const textbox = await screen.findByRole('textbox');
    await waitFor(() => expect(textbox.textContent).toContain('Важно'));

    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0] as ComposerSubmit;
    expect(payload.textFormat).toBe('markdown');
    expect(payload.text).toContain('**Важно**');
    expect(payload.text).toContain('++проверить++');
    expect(payload.text).toContain('{c:red}срочно{/c}');
  });

  it('сохраняет ведущие #, +, - и * при загрузке черновика и экранирует их при отправке (#1790)', async () => {
    const onSubmit = vi.fn();
    useChatDrafts.getState().setText(KEY, '\\# Заголовок\n\\+ Плюс\n\\- Минус\n\\* Звёздочка');
    mountRichComposer(onSubmit);

    const textbox = await screen.findByRole('textbox');
    await waitFor(() => expect(textbox.textContent).toContain('# Заголовок'));
    expect(textbox.textContent).toContain('+ Плюс');
    expect(textbox.textContent).toContain('- Минус');
    expect(textbox.textContent).toContain('* Звёздочка');
    expect(textbox.querySelector('h1')).toBeNull();
    expect(textbox.querySelector('ul')).toBeNull();

    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0] as ComposerSubmit;
    expect(payload.textFormat).toBe('markdown');
    expect(payload.text).toContain('\\# Заголовок');
    expect(payload.text).toContain('\\+ Плюс');
    expect(payload.text).toContain('\\- Минус');
    expect(payload.text).toContain('\\* Звёздочка');
  });

  it('«вечный курсор» фокусирует contentEditable Tiptap-поле через focusComposerWhenFree', async () => {
    mountRichComposer();
    const textbox = await screen.findByRole('textbox');
    (document.activeElement as HTMLElement | null)?.blur?.();

    await act(async () => {
      focusComposerWhenFree(KEY);
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    });
    expect(document.activeElement).toBe(textbox);
  });

  it('правка старого plain-сообщения экранирует инженерные маркеры > и -', () => {
    useChatDrafts.getState().setEdit(KEY, {
      id: 'm1',
      conversationId: CONV,
      seq: 1,
      clientMessageId: 'c1',
      author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
      text: '> 500 кПа\n- 150 мм',
      textFormat: 'plain',
      replyToId: null,
      reply: null,
      threadRootId: null,
      threadRepliesCount: 0,
      reactions: [],
      attachments: [],
      editedAt: null,
      deletedAt: null,
      pinned: false,
      forwardedFrom: null,
      readAt: null,
      readBy: [],
      urgent: false,
      mentionedUserIds: [],
      linkPreview: null,
      createdAt: new Date().toISOString(),
    });
    const draft = useChatDrafts.getState().drafts[KEY];
    expect(draft?.text).toContain('\\> 500 кПа');
    expect(draft?.text).toContain('\\- 150 мм');
  });

  it('обновляет черновик при вставке текста, обрабатывает вставку файлов и @-автокомплит', async () => {
    const uid = '550e8400-e29b-41d4-a716-446655440000';
    apiMock.mockImplementation((path: string) => {
      if (path === '/chat/urgent/policy') return Promise.resolve(URGENT_POLICY);
      if (String(path).includes('/members')) {
        return Promise.resolve({
          items: [
            {
              user: { id: uid, displayName: 'Анна Петрова', avatarUrl: null },
              role: 'member',
              joinedAt: new Date().toISOString(),
            },
          ],
          nextCursor: null,
        });
      }
      return Promise.resolve(undefined);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ChatComposer, {
          placeholder: 'Написать сообщение…',
          focusId: KEY,
          conversationId: CONV,
          attachmentsEnabled: true,
          onSubmit: vi.fn(),
        }),
      ),
    );

    const textbox = await screen.findByRole('textbox');
    // Вставка текста обновляет черновик и детектирует запрос @-упоминания.
    fireEvent.paste(textbox, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === 'text/plain' ? 'Привет @Анн' : ''),
      },
    });
    await waitFor(() => expect(useChatDrafts.getState().drafts[KEY]?.text).toContain('@Анн'));

    // Вставка файла из буфера добавляет файл в черновик вложений (handleRichPasteFiles).
    const file = new File(['hello'], 'plan.pdf', { type: 'application/pdf' });
    fireEvent.paste(textbox, { clipboardData: { files: [file], getData: () => '' } });
    await waitFor(() =>
      expect(useChatDrafts.getState().drafts[KEY]?.attachments.map((a) => a.fileName)).toContain(
        'plan.pdf',
      ),
    );
  });

  it('восстанавливает @упоминания после restoreFromWire и сохраняет их в RichChatField (#720)', async () => {
    const uid = '550e8400-e29b-41d4-a716-446655440000';
    useChatDrafts.getState().restoreFromWire(KEY, `Посмотри @[Анна](user:${uid}) пожалуйста`);
    const onSubmit = vi.fn();
    mountRichComposer(onSubmit);

    const textbox = await screen.findByRole('textbox');
    await waitFor(() =>
      expect(textbox.querySelector('.rt-mention-chip')?.textContent).toBe('Анна'),
    );

    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0] as ComposerSubmit;
    expect(payload.text).toContain(`@[Анна](user:${uid})`);
  });

  it('при двух открытых композерах (канал + обсуждение) ввод текста не перекидывает фокус на соседнее поле (#1294)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          'div',
          null,
          createElement(ChatComposer, {
            placeholder: 'Новое сообщение в канал…',
            focusId: `feed:${CONV}`,
            conversationId: CONV,
            onSubmit: vi.fn(),
          }),
          createElement(ChatComposer, {
            placeholder: 'Ответить в обсуждении…',
            focusId: `thread:root-1`,
            conversationId: CONV,
            onSubmit: vi.fn(),
          }),
        ),
      ),
    );

    const feedBox = await screen.findByLabelText('Новое сообщение в канал…');
    const threadBox = await screen.findByLabelText('Ответить в обсуждении…');
    // После монтажа обоих композеров активен тред — сбрасываем счётчики фокуса до ввода.
    expect(document.activeElement).toBe(threadBox);
    const feedFocusSpy = vi.spyOn(feedBox, 'focus');
    const threadFocusSpy = vi.spyOn(threadBox, 'focus');

    fireEvent.paste(threadBox, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === 'text/plain' ? 'Привет' : ''),
      },
    });
    await waitFor(() =>
      expect(useChatDrafts.getState().drafts['thread:root-1']?.text).toBe('Привет'),
    );

    // Набор текста не должен вызывать unregister/register и перебрасывать фокус в канал и обратно.
    expect(feedFocusSpy).not.toHaveBeenCalled();
    expect(threadFocusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(threadBox);
  });

  it('ввод в поиск при открытом чате остаётся в поиске, а не в поле сообщения (#1305)', async () => {
    // Репро владельца 07.12.2026: чат открыт, человек печатает в строке поиска
    // списка бесед — ре-рендер мессенджера перерегистрировал композер, и
    // вторая буква улетала в поле сообщения.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Host() {
      const [query, setQuery] = useState('');
      return createElement(
        QueryClientProvider,
        { client },
        createElement('input', {
          'aria-label': 'поиск',
          value: query,
          onChange: (event) => setQuery(event.currentTarget.value),
        }),
        createElement(ChatComposer, {
          placeholder: 'Написать сообщение…',
          focusId: KEY,
          conversationId: CONV,
          onSubmit: () => {},
        }),
      );
    }

    render(createElement(Host));
    const search = screen.getByLabelText('поиск') as HTMLInputElement;
    const editor = await screen.findByRole('textbox', { name: 'Написать сообщение…' });

    search.focus();
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: 'a' } });
    expect(search.value).toBe('a');
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: 'ар' } });
    expect(search.value).toBe('ар');
    expect(document.activeElement).toBe(search);
    expect(editor.textContent ?? '').toBe('');
  });
});
