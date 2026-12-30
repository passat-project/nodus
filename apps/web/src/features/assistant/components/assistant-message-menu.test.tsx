// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { AssistantMessageMenu } from './assistant-message-menu.js';
import { toChatMessage } from '../model/assistant-messages.js';

/**
 * Контекстные команды на пузыре ассистента (18.11.2026): правый клик открывает
 * меню канона чатов с «Копировать», которое кладёт исходный текст в буфер.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function bubble(text: string) {
  const message = toChatMessage(
    {
      id: '00000000-0000-4000-8000-000000000001',
      role: 'assistant',
      text,
      reasoning: null,
      createdAt: '2026-11-18T09:00:00.000Z',
      runId: null,
      streaming: false,
      errorCode: null,
      toolCalls: [],
      notes: [],
      workMs: null,
      actions: [],
      actionBatch: null,
    },
    null,
  );
  return render(
    <AssistantMessageMenu message={message}>
      <div data-testid="bubble">{text}</div>
    </AssistantMessageMenu>,
  );
}

describe('AssistantMessageMenu: контекстное меню', () => {
  it('правый клик открывает меню с «Копировать» и копирует текст', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    // Radix-меню в jsdom требует pointer-capture/scroll-заглушек.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;

    bubble('Ответ агента');
    fireEvent.contextMenu(screen.getByTestId('bubble'));
    const item = await screen.findByRole('menuitem', { name: ui.chat.menu.copy });
    fireEvent.click(item);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Ответ агента'));
  });

  it('копирует форматированный ответ ИИ чистым текстом и HTML с data-nodus-rich="1" без звёздочек (#2042)', async () => {
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    const items: Array<{ data: Record<string, Blob> }> = [];
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
        items.push(this);
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', { clipboard: { write, writeText } });
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;

    const message = toChatMessage(
      {
        id: '00000000-0000-4000-8000-000000000002',
        role: 'assistant',
        text: '**Итог**: готово\n- Пункт 1',
        reasoning: null,
        createdAt: '2026-12-30T09:00:00.000Z',
        runId: null,
        streaming: false,
        errorCode: null,
        toolCalls: [],
        notes: [],
        workMs: null,
        actions: [],
        actionBatch: null,
      },
      null,
    );
    render(
      <AssistantMessageMenu message={message}>
        <div data-testid="ai-bubble">
          <div data-slot="assistant-markdown">
            <p>
              <strong>Итог</strong>: готово
            </p>
            <ul>
              <li>Пункт 1</li>
            </ul>
          </div>
        </div>
      </AssistantMessageMenu>,
    );

    fireEvent.contextMenu(screen.getByTestId('ai-bubble'));
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    const plainText = await items[0]!.data['text/plain']!.text();
    const htmlText = await items[0]!.data['text/html']!.text();
    expect(plainText).toContain('Итог: готово');
    expect(plainText).not.toContain('**');
    expect(htmlText).toContain('data-nodus-rich="1"');
    expect(htmlText).toContain('<strong>Итог</strong>');
    expect(htmlText).toContain('<ul><li>Пункт 1</li></ul>');
  });

  it('для вопроса сотрудника копирует чистый текст без sr-only автора, метки времени и HTML (#2042)', async () => {
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('ClipboardItem', class {});
    vi.stubGlobal('navigator', { clipboard: { write, writeText } });
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;

    const userMessage = toChatMessage(
      {
        id: '00000000-0000-4000-8000-000000000003',
        role: 'user',
        text: 'размер 2*3*4',
        reasoning: null,
        createdAt: '2026-12-30T09:05:00.000Z',
        runId: null,
        streaming: false,
        errorCode: null,
        toolCalls: [],
        notes: [],
        workMs: null,
        actions: [],
        actionBatch: null,
      },
      null,
    );
    render(
      <AssistantMessageMenu message={userMessage}>
        <div data-testid="user-bubble">
          <span className="sr-only">Иван Петров: </span>
          <span data-slot="message-text">размер 2*3*4</span>
          <span>15:42</span>
          <span>15:42</span>
        </div>
      </AssistantMessageMenu>,
    );

    fireEvent.contextMenu(screen.getByTestId('user-bubble'));
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('размер 2*3*4'));
    expect(write).not.toHaveBeenCalled();
  });
});
