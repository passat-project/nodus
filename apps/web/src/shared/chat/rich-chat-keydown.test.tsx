// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { isEscapePassthrough } from '../lib/overlay-layers.js';
import { createRichTextExtensions } from '../rich-text/rich-text-extensions.js';
import { useChatDrafts } from './chat-drafts.js';
import { useForwardPending } from './forward-pending.js';
import {
  applyMentionNodeEdit,
  detectEditorMentionQuery,
  handleRichChatKeyDown,
  resolveMentionClickTarget,
  RichMentionEditPopover,
  type RichChatKeyContext,
} from './rich-chat-keydown.js';

/** Создаёт живой headless-инстанс Tiptap с профилем `chat` для тестов клавиатуры и чипов. */
function makeChatEditor(content = '') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = new Editor({
    element: el,
    extensions: createRichTextExtensions({ profile: 'chat' }),
    content,
    contentType: 'markdown',
  });
  return {
    editor,
    destroy: () => {
      editor.destroy();
      el.remove();
    },
  };
}

/** Базовый контекст `handleRichChatKeyDown` со всеми колбэками-шпионами. */
function makeCtx(overrides: Partial<RichChatKeyContext> = {}): RichChatKeyContext {
  return {
    focusId: 'conversation:test-1',
    onSubmit: vi.fn(),
    onEditLast: vi.fn(),
    hasReply: false,
    hasEdit: false,
    pendingForward: false,
    mention: {
      open: false,
      count: 0,
      active: 0,
      setActive: vi.fn(),
      pick: vi.fn(),
      dismiss: vi.fn(),
    },
    ...overrides,
  };
}

/** Конструирует KeyboardEvent для передачи в handleRichChatKeyDown. */
function keyEvt(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, cancelable: true, ...init });
}

afterEach(() => {
  cleanup();
  useChatDrafts.setState({ drafts: {} });
  useForwardPending.setState({ pendings: {} });
});

describe('handleRichChatKeyDown — клавиатура визуального чат-композера (#720)', () => {
  it('игнорирует IME-композицию, вставляет hardBreak по Ctrl+Enter и отправляет по Enter', () => {
    const { editor, destroy } = makeChatEditor('Привет');
    try {
      const ctx = makeCtx();
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter', { isComposing: true }), ctx)).toBe(
        false,
      );

      // Перенос строки Ctrl+Enter вставляет hardBreak.
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter', { ctrlKey: true }), ctx)).toBe(
        true,
      );
      expect(ctx.onSubmit).not.toHaveBeenCalled();

      // Обычный Enter вне списка и блока кода вызывает отправку.
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter'), ctx)).toBe(true);
      expect(ctx.onSubmit).toHaveBeenCalledTimes(1);
    } finally {
      destroy();
    }
  });

  it('не отправляет по Enter внутри маркированного списка и блока кода', () => {
    const { editor, destroy } = makeChatEditor('- пункт');
    try {
      editor.commands.focus('end');
      const ctx = makeCtx();
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter'), ctx)).toBe(false);
      expect(ctx.onSubmit).not.toHaveBeenCalled();

      editor.commands.setContent('```\ncode\n```', { contentType: 'markdown' });
      editor.commands.setTextSelection(2);
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter'), ctx)).toBe(false);
      expect(ctx.onSubmit).not.toHaveBeenCalled();
    } finally {
      destroy();
    }
  });

  it('не отправляет по Enter внутри ячейки таблицы и сохраняет GFM-таблицу при round-trip', () => {
    const md = '| ФИО | Отдел |\n| --- | --- |\n| Иванов | ОКР |';
    const { editor, destroy } = makeChatEditor(md);
    try {
      let cellPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (cellPos === -1 && node.type.name === 'tableCell') {
          cellPos = pos + 2;
        }
      });
      expect(cellPos).toBeGreaterThan(0);
      editor.commands.setTextSelection(cellPos);

      const ctx = makeCtx();
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter'), ctx)).toBe(false);
      expect(ctx.onSubmit).not.toHaveBeenCalled();

      // Внутри ячейки Ctrl+Enter и Cmd+Enter отправляют сообщение.
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter', { ctrlKey: true }), ctx)).toBe(
        true,
      );
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter', { metaKey: true }), ctx)).toBe(
        true,
      );
      expect(ctx.onSubmit).toHaveBeenCalledTimes(2);

      const serialized = editor.getMarkdown();
      expect(serialized).toContain('ФИО');
      expect(serialized).toContain('Иванов');
      expect(serialized).toContain('|');

      // Пустая таблица по ArrowUp не запускает редактирование последнего сообщения.
      editor.commands.setContent('| | |\n| --- | --- |\n| | |', { contentType: 'markdown' });
      let emptyCellPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (emptyCellPos === -1 && node.type.name === 'tableCell') emptyCellPos = pos + 2;
      });
      editor.commands.setTextSelection(emptyCellPos);
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowUp'), ctx)).toBe(false);
      expect(ctx.onEditLast).not.toHaveBeenCalled();
    } finally {
      destroy();
    }
  });

  it('ArrowUp в пустом абзаце рядом с пустой таблицей не правит последнее сообщение (#1702)', () => {
    const { editor, destroy } = makeChatEditor('');
    try {
      editor.commands.setContent('| | |\n| --- | --- |\n| | |', { contentType: 'markdown' });
      editor.commands.insertContentAt(0, { type: 'paragraph' });
      const doc = editor.state.doc;
      expect(doc.textContent.length).toBe(0);
      expect(doc.childCount).toBeGreaterThan(1);
      editor.commands.setTextSelection(1);
      const ctx = makeCtx();
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowUp'), ctx)).toBe(false);
      expect(ctx.onEditLast).not.toHaveBeenCalled();
    } finally {
      destroy();
    }
  });

  it('управляет автокомплитом @упоминаний и плашкой стикеров', () => {
    const { editor, destroy } = makeChatEditor('@ив');
    try {
      const mention = {
        open: true,
        count: 3,
        active: 0,
        setActive: vi.fn(),
        pick: vi.fn(),
        dismiss: vi.fn(),
      };
      const ctx = makeCtx({ mention });
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowDown'), ctx)).toBe(true);
      expect(mention.setActive).toHaveBeenCalledWith(1);
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowUp'), ctx)).toBe(true);
      expect(mention.setActive).toHaveBeenCalledWith(2);
      expect(handleRichChatKeyDown(editor.view, keyEvt('Tab'), ctx)).toBe(true);
      expect(mention.pick).toHaveBeenCalledWith(0);
      expect(handleRichChatKeyDown(editor.view, keyEvt('Escape'), ctx)).toBe(true);
      expect(mention.dismiss).toHaveBeenCalledTimes(1);

      const st = {
        open: true,
        count: 2,
        active: null as number | null,
        setActive: vi.fn(),
        pick: vi.fn(),
        dismiss: vi.fn(),
      };
      const ctxSt = makeCtx({ stickerSuggest: st });
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowRight'), ctxSt)).toBe(true);
      expect(st.setActive).toHaveBeenCalledWith(0);
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowLeft'), ctxSt)).toBe(true);
      expect(st.setActive).toHaveBeenCalledWith(1);
      st.active = 1;
      expect(handleRichChatKeyDown(editor.view, keyEvt('Enter'), ctxSt)).toBe(true);
      expect(st.pick).toHaveBeenCalledWith(1);
      expect(handleRichChatKeyDown(editor.view, keyEvt('Escape'), ctxSt)).toBe(true);
      expect(st.dismiss).toHaveBeenCalledTimes(1);
    } finally {
      destroy();
    }
  });

  it('выполняет Esc-каскад (forward → reply → edit) и ArrowUp для правки последнего', () => {
    const { editor, destroy } = makeChatEditor('');
    try {
      const clearFwd = vi.spyOn(useForwardPending.getState(), 'clear');
      const cancelReply = vi.spyOn(useChatDrafts.getState(), 'cancelReply');
      const cancelEdit = vi.spyOn(useChatDrafts.getState(), 'cancelEdit');

      expect(
        handleRichChatKeyDown(editor.view, keyEvt('Escape'), makeCtx({ pendingForward: true })),
      ).toBe(true);
      expect(clearFwd).toHaveBeenCalledWith('conversation:test-1');

      expect(
        handleRichChatKeyDown(editor.view, keyEvt('Escape'), makeCtx({ hasReply: true })),
      ).toBe(true);
      expect(cancelReply).toHaveBeenCalledWith('conversation:test-1');

      expect(handleRichChatKeyDown(editor.view, keyEvt('Escape'), makeCtx({ hasEdit: true }))).toBe(
        true,
      );
      expect(cancelEdit).toHaveBeenCalledWith('conversation:test-1');

      expect(handleRichChatKeyDown(editor.view, keyEvt('Escape'), makeCtx())).toBe(false);

      const onEditLast = vi.fn();
      expect(handleRichChatKeyDown(editor.view, keyEvt('ArrowUp'), makeCtx({ onEditLast }))).toBe(
        true,
      );
      expect(onEditLast).toHaveBeenCalledTimes(1);
    } finally {
      destroy();
    }
  });
});

describe('утилиты @упоминаний и RichMentionEditPopover (#720)', () => {
  it('детектирует запрос @упоминания, находит чип по клику, переименовывает и удаляет его', () => {
    const uid = '550e8400-e29b-41d4-a716-446655440000';
    const { editor, destroy } = makeChatEditor('Привет @ив');
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      const hit = detectEditorMentionQuery(editor);
      expect(hit?.query).toBe('ив');

      // Вставляем атомарный узел упоминания и проверяем сериализацию Markdown.
      editor.commands.setContent('');
      editor.commands.insertMention({ id: uid, label: 'Иван' });
      expect(editor.getMarkdown()).toContain(`@[Иван](user:${uid})`);

      // Клик по DOM-чипу .rt-mention-chip возвращает цель редактирования.
      const chip = editor.view.dom.querySelector<HTMLElement>('.rt-mention-chip');
      expect(chip).not.toBeNull();
      const evt = new MouseEvent('click');
      Object.defineProperty(evt, 'target', { value: chip });
      const target = resolveMentionClickTarget(editor.view, 1, evt);
      expect(target?.id).toBe(uid);
      expect(target?.label).toBe('Иван');

      // Переименование склонения обновляет подпись чипа.
      applyMentionNodeEdit(editor, target!.pos, 'Ивану');
      expect(editor.getMarkdown()).toContain(`@[Ивану](user:${uid})`);

      // Пустая строка удаляет чип целиком.
      applyMentionNodeEdit(editor, target!.pos, '   ');
      expect(editor.getMarkdown()).not.toContain(uid);
    } finally {
      destroy();
    }
  });

  it('RichMentionEditPopover сохраняет по Enter/кнопке и удаляет чип', () => {
    const onLabelChange = vi.fn();
    const onApply = vi.fn();
    const onRemove = vi.fn();
    const onClose = vi.fn();

    render(
      <RichMentionEditPopover
        target={{ pos: 1, id: 'all', label: 'Все', rect: new DOMRect(10, 10, 40, 20) }}
        label="Все"
        onLabelChange={onLabelChange}
        onApply={onApply}
        onRemove={onRemove}
        onClose={onClose}
      />,
    );

    const input = screen.getByDisplayValue('Все');
    fireEvent.change(input, { target: { value: 'Всем' } });
    expect(onLabelChange).toHaveBeenCalledWith('Всем');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.common.remove }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('помечает свободный Escape на проброс (markEscapePassthrough), но не при активном ответе или чужом preventDefault (#1311)', () => {
    const { editor, destroy } = makeChatEditor('Привет');
    try {
      // Чистый композер: Escape помечен для проброса в SliderPanel.
      const freeEsc = keyEvt('Escape');
      expect(handleRichChatKeyDown(editor.view, freeEsc, makeCtx())).toBe(false);
      expect(isEscapePassthrough(freeEsc)).toBe(true);

      // При активном ответе Escape потребляется композером, метка проброса не ставится.
      const replyEsc = keyEvt('Escape');
      expect(handleRichChatKeyDown(editor.view, replyEsc, makeCtx({ hasReply: true }))).toBe(true);
      expect(isEscapePassthrough(replyEsc)).toBe(false);

      // Если верхний слой (тред/лайтбокс) уже вызвал preventDefault — метка проброса не ставится.
      const handledEsc = keyEvt('Escape');
      handledEsc.preventDefault();
      expect(handleRichChatKeyDown(editor.view, handledEsc, makeCtx())).toBe(false);
      expect(isEscapePassthrough(handledEsc)).toBe(false);
    } finally {
      destroy();
    }
  });
});
