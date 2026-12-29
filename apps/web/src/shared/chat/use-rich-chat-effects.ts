import { useEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';

import { isTouchOrMobile } from '../lib/use-mobile.js';
import { escapeRichTextMarkers } from '../rich-text/rich-text-markdown-escape.js';
import { registerComposer, unregisterComposer } from './composer-focus.js';
import type { useMentionAutocomplete } from './composer-mention-autocomplete.js';
import type { detectEditorMentionQuery } from './rich-chat-keydown.js';

/** Снимок состояния автокомплита людей и сущностей для стабильного обработчика клавиатуры Tiptap (#1395). */
export interface RichChatMentionState {
  open: boolean;
  hit: ReturnType<typeof detectEditorMentionQuery>;
  candidates: ReturnType<typeof useMentionAutocomplete>['candidates'];
  active: number;
  setActive: (i: number) => void;
  entityOpen: boolean;
  entityCount: number;
  entityActive: number;
  setEntityActive: (i: number) => void;
  pickEntity: (i: number) => void;
  dismissEntity: () => void;
}

/** Начальное пустое состояние `mentionRef` до первого рендера автокомплита. */
export const EMPTY_RICH_CHAT_MENTION_STATE: RichChatMentionState = {
  open: false,
  hit: null,
  candidates: [],
  active: 0,
  setActive: () => {},
  entityOpen: false,
  entityCount: 0,
  entityActive: 0,
  setEntityActive: () => {},
  pickEntity: () => {},
  dismissEntity: () => {},
};

export interface RichChatFieldHandle {
  /** Текущий экземпляр Tiptap-редактора (для внешней панели `Aa`). */
  editor: Editor | null;
  /** Вставляет эмодзи или текст в позицию каретки. */
  insertText: (value: string) => void;
  /** Передаёт фокус в конец текста редактора. */
  focus: () => void;
  /** Скрывает открытую панель автокомплита `@упоминаний` (для Esc в модальном окне). */
  dismissMention: () => void;
}

export interface RichChatFieldProps {
  focusId: string;
  conversationId?: string;
  /** Контекстный проект для буста подсказок `++`/`@@` (#1395). */
  projectId?: string;
  typingThreadRootId?: string | null;
  value: string;
  onChange: (markdown: string, plainText: string, caretOffset: number) => void;
  /** Внешняя синхронизация `value` (очистка/восстановление черновика): идёт
   *  с `emitUpdate: false`, поэтому plain/caret сообщаем отдельно — иначе
   *  производные состояния (плашка стикеров-подсказок) видят старый текст (#1823). */
  onExternalChange?: (plainText: string, caretOffset: number) => void;
  onSubmit: () => void;
  onPasteFiles?: (files: File[]) => void;
  onEditLast?: () => void;
  hasReply?: boolean;
  hasEdit?: boolean;
  pendingForward?: boolean;
  placeholder: string;
  registerHandle?: (handle: RichChatFieldHandle | null) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onGrownChange?: (grown: boolean) => void;
  onMentionOpenChange?: (open: boolean) => void;
  stickerSuggest?: {
    open: boolean;
    count: number;
    active: number | null;
    setActive: (i: number | null) => void;
    pick: (i: number) => void;
    dismiss: () => void;
  };
  registerFocusOwner?: boolean;
  /** Отправлять WS `chat.typing` при вводе (выключается в модальном окне вложений `AttachSendDialog`, #1880). */
  emitTypingEnabled?: boolean;
  /** Показывать плавающую панель на выделении (выключается при раскрытой верхней панели `Aa`). */
  showBubbleMenu?: boolean;
  className?: string;
}

/**
 * Побочные эффекты поля ввода мессенджера (#720, #1294, #1395):
 * синхронизация внешнего `value`, регистрация императивного handle,
 * «вечный курсор» фокуса и отслеживание многострочного роста редактора.
 * Вынесен из `rich-chat-field.tsx` по правилу I5 (≤ 300 строк).
 */
export function useRichChatEffects({
  editor,
  focusId,
  value,
  lastEmittedRef,
  registerFocusOwner,
  onGrownChange,
  anyMentionOpen,
  onDismissMention,
  callbacksRef,
}: {
  editor: Editor | null;
  focusId: string;
  value: string;
  lastEmittedRef: RefObject<string>;
  registerFocusOwner: boolean;
  onGrownChange?: (grown: boolean) => void;
  anyMentionOpen: boolean;
  onDismissMention: () => void;
  callbacksRef: RefObject<{
    onEditorReady?: (editor: Editor | null) => void;
    registerHandle?: (handle: RichChatFieldHandle | null) => void;
    onMentionOpenChange?: (open: boolean) => void;
    onExternalChange?: (plainText: string, caretOffset: number) => void;
  }>;
}) {
  const dismissRef = useRef(onDismissMention);
  dismissRef.current = onDismissMention;

  // Сообщаем родителю о состоянии панели автокомплита (люди или сущности) (#1294, #1395).
  useEffect(() => {
    callbacksRef.current.onMentionOpenChange?.(anyMentionOpen);
  }, [anyMentionOpen, callbacksRef]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(escapeRichTextMarkers(value, 'chat'), {
      contentType: 'markdown',
      emitUpdate: false,
    });
    // На телефоне восстановление черновика при входе не должно выкидывать клавиатуру (#1283).
    if (value.length > 0 && !isTouchOrMobile()) editor.commands.focus('end');
    // emitUpdate=false не зовёт onUpdate — синхронизируем plain/caret вручную (#1823).
    const caret = editor.state.selection.empty
      ? editor.state.doc.textBetween(0, editor.state.selection.from, '\n').length
      : -1;
    callbacksRef.current.onExternalChange?.(editor.getText(), caret);
  }, [editor, lastEmittedRef, value, callbacksRef]);

  // Передаём экземпляр редактора и императивный handle родителю только при смене editor (#1294).
  useEffect(() => {
    const cb = callbacksRef.current;
    if (!editor || editor.isDestroyed) {
      cb.onEditorReady?.(null);
      cb.registerHandle?.(null);
      return;
    }
    cb.onEditorReady?.(editor);
    cb.registerHandle?.({
      editor,
      insertText: (val) => {
        if (!editor.isDestroyed) editor.chain().focus().insertContent(val).run();
      },
      focus: () => {
        if (!editor.isDestroyed) editor.commands.focus('end');
      },
      dismissMention: () => dismissRef.current(),
    });
    return () => {
      cb.registerHandle?.(null);
      cb.onEditorReady?.(null);
    };
  }, [callbacksRef, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !registerFocusOwner) return;
    const dom = editor.view.dom;
    registerComposer(focusId, dom);
    return () => {
      unregisterComposer(focusId, dom);
    };
  }, [editor, focusId, registerFocusOwner]);

  useEffect(() => {
    if (!onGrownChange || !editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const ro = new ResizeObserver(() => {
      const base = Number.parseFloat(getComputedStyle(dom).minHeight) || dom.clientHeight;
      onGrownChange(dom.clientHeight > base + 4);
    });
    ro.observe(dom);
    return () => ro.disconnect();
  }, [editor, onGrownChange]);
}
