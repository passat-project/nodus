import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { cn } from '@nodus/ui/lib/utils';

import { suppressShellContextMenu } from '../desktop/shell-context-menu.js';
import { isTouchOrMobile } from '../lib/use-mobile.js';
import { RichTextBubbleMenu } from '../rich-text/rich-text-bubble-menu.js';
import { createRichTextExtensions } from '../rich-text/rich-text-extensions.js';
import '../rich-text/rich-text.css';
import { emitTyping } from '../socket/typing-emitter.js';
import {
  MentionAutocompletePanel,
  useMentionAutocomplete,
} from './composer-mention-autocomplete.js';
import { registerComposer, unregisterComposer } from './composer-focus.js';
import {
  applyMentionNodeEdit,
  detectEditorMentionQuery,
  handleRichChatKeyDown,
  resolveMentionClickTarget,
  RichMentionEditPopover,
  type MentionEditTarget,
} from './rich-chat-keydown.js';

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

/**
 * Визуальное поле ввода мессенджера на Tiptap v3 (ADR-0063, #720):
 * расширенный безопасный Markdown, нативные чипы `@упоминаний`, плавающая панель
 * на выделении, клавиатура мессенджера и «вечный курсор».
 */
export function RichChatField({
  focusId,
  conversationId,
  typingThreadRootId = null,
  value,
  onChange,
  onSubmit,
  onPasteFiles,
  onEditLast,
  hasReply = false,
  hasEdit = false,
  pendingForward = false,
  placeholder,
  registerHandle,
  onEditorReady,
  onGrownChange,
  onMentionOpenChange,
  stickerSuggest,
  registerFocusOwner = true,
  showBubbleMenu = true,
  className,
}: {
  focusId: string;
  conversationId?: string;
  typingThreadRootId?: string | null;
  value: string;
  onChange: (markdown: string, plainText: string, caretOffset: number) => void;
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
  /** Показывать плавающую панель на выделении (выключается при раскрытой верхней панели `Aa`). */
  showBubbleMenu?: boolean;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string>(value);
  const [mentionHit, setMentionHit] = useState<ReturnType<typeof detectEditorMentionQuery>>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [editMention, setEditMention] = useState<MentionEditTarget | null>(null);
  const [editLabel, setEditLabel] = useState('');

  const liveCallbacks = {
    onChange,
    onSubmit,
    onPasteFiles,
    onEditLast,
    onEditorReady,
    registerHandle,
    onMentionOpenChange,
    hasReply,
    hasEdit,
    pendingForward,
    stickerSuggest,
    conversationId,
    typingThreadRootId,
    focusId,
  };
  const callbacksRef = useRef(liveCallbacks);
  callbacksRef.current = liveCallbacks;

  const syntheticText = mentionHit ? `@${mentionHit.query}` : '';
  const autocomplete = useMentionAutocomplete(conversationId, syntheticText, syntheticText.length);
  const mentionOpen = mentionHit !== null && mentionHit.start !== dismissedStart;
  const pickMentionRef = useRef<(index: number) => void>(() => {});
  const liveMention = {
    open: mentionOpen,
    hit: mentionHit,
    candidates: autocomplete.candidates,
    active: autocomplete.active,
    setActive: autocomplete.setActive,
  };
  const mentionRef = useRef(liveMention);
  mentionRef.current = liveMention;

  const extensions = useMemo(
    () => createRichTextExtensions({ profile: 'chat', placeholder }),
    [placeholder],
  );

  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions,
    content: value,
    contentType: 'markdown',
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': placeholder,
        class: cn(
          'rt-prosemirror rt-prosemirror-chat max-h-[30dvh] min-h-8 overflow-y-auto px-1.5 py-1.5 [scrollbar-width:none] md:max-h-[45vh] [&::-webkit-scrollbar]:hidden',
          className,
        ),
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        callbacksRef.current.onPasteFiles?.(files);
        return true;
      },
      handleClick: (view, pos, event) => {
        const target = resolveMentionClickTarget(view, pos, event);
        if (!target) return false;
        setEditMention(target);
        setEditLabel(target.label);
        return true;
      },
      handleKeyDown: (view, event) => {
        const cb = callbacksRef.current;
        const m = mentionRef.current;
        return handleRichChatKeyDown(view, event, {
          focusId: cb.focusId,
          onSubmit: cb.onSubmit,
          onEditLast: cb.onEditLast,
          hasReply: cb.hasReply,
          hasEdit: cb.hasEdit,
          pendingForward: cb.pendingForward,
          stickerSuggest: cb.stickerSuggest,
          mention: {
            open: m.open,
            count: m.candidates.length,
            active: m.active,
            setActive: m.setActive,
            pick: (idx) => pickMentionRef.current(idx),
            dismiss: () => setDismissedStart(m.hit?.start ?? null),
          },
        });
      },
    },
    onUpdate: ({ editor: current }) => {
      const md = current.getMarkdown().trimEnd();
      const plain = current.getText();
      // Смещение каретки в координатах plain (не ProseMirror +1) — иначе стикеры-подсказки не открываются (#720).
      const caret = current.state.selection.empty
        ? current.state.doc.textBetween(0, current.state.selection.from, '\n').length
        : -1;
      lastEmittedRef.current = md;
      setMentionHit(detectEditorMentionQuery(current));
      callbacksRef.current.onChange(md, plain, caret);
      if (callbacksRef.current.conversationId && md.length > 0) {
        emitTyping(callbacksRef.current.conversationId, callbacksRef.current.typingThreadRootId);
      }
    },
    onSelectionUpdate: ({ editor: current }) => {
      setMentionHit(detectEditorMentionQuery(current));
    },
  });

  const pickMention = useCallback(
    (index: number) => {
      const hit = mentionRef.current.hit;
      const candidate = mentionRef.current.candidates[index];
      if (!editor || !hit || !candidate) return;
      editor
        .chain()
        .focus()
        .deleteRange({ from: hit.from, to: hit.to })
        .insertMention({ id: candidate.id, label: candidate.displayName })
        .run();
      setMentionHit(null);
      setDismissedStart(null);
    },
    [editor],
  );
  pickMentionRef.current = pickMention;

  // Сообщаем родителю о состоянии панели @-автокомплита без привязки к ссылке колбэка (#1294).
  useEffect(() => {
    callbacksRef.current.onMentionOpenChange?.(mentionOpen);
  }, [mentionOpen]);

  useEffect(() => {
    if (!editor || value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    // На телефоне восстановление черновика при входе не должно выкидывать клавиатуру (#1283).
    if (value.length > 0 && !isTouchOrMobile()) editor.commands.focus('end');
  }, [editor, value]);

  // Передаём экземпляр редактора и императивный handle родителю только при смене editor (#1294).
  useEffect(() => {
    callbacksRef.current.onEditorReady?.(editor);
    if (!editor) {
      callbacksRef.current.registerHandle?.(null);
      return;
    }
    callbacksRef.current.registerHandle?.({
      editor,
      insertText: (val) => editor.chain().focus().insertContent(val).run(),
      focus: () => editor.commands.focus('end'),
      dismissMention: () => setDismissedStart(mentionRef.current.hit?.start ?? null),
    });
    return () => {
      callbacksRef.current.registerHandle?.(null);
      callbacksRef.current.onEditorReady?.(null);
    };
  }, [editor]);

  // Регистрация «вечного курсора» зависит строго от editor/focusId/registerFocusOwner (#1294):
  // нестабильные колбэки родителя при наборе текста не должны вызывать unregisterComposer
  // и перебрасывать фокус в соседний композер (канал ↔ обсуждение).
  useEffect(() => {
    if (!editor || !registerFocusOwner) return;
    const dom = editor.view.dom;
    registerComposer(focusId, dom);
    return () => {
      unregisterComposer(focusId, dom);
    };
  }, [editor, focusId, registerFocusOwner]);

  useEffect(() => {
    if (!onGrownChange || !editor) return;
    const dom = editor.view.dom;
    const ro = new ResizeObserver(() => {
      const base = Number.parseFloat(getComputedStyle(dom).minHeight) || dom.clientHeight;
      onGrownChange(dom.clientHeight > base + 4);
    });
    ro.observe(dom);
    return () => ro.disconnect();
  }, [editor, onGrownChange]);

  const applyMentionRename = () => {
    if (!editor || !editMention) return;
    applyMentionNodeEdit(editor, editMention.pos, editLabel);
    setEditMention(null);
  };

  const removeMentionNode = () => {
    if (!editor || !editMention) return;
    applyMentionNodeEdit(editor, editMention.pos, null);
    setEditMention(null);
  };

  return (
    <span
      ref={containerRef}
      onContextMenu={suppressShellContextMenu}
      className="relative flex min-w-0 flex-1 flex-col"
    >
      {mentionOpen ? (
        <MentionAutocompletePanel
          candidates={autocomplete.candidates}
          active={autocomplete.active}
          onHover={autocomplete.setActive}
          onPick={pickMention}
          anchorRef={containerRef as never}
        />
      ) : null}

      <EditorContent editor={editor} />
      {showBubbleMenu ? <RichTextBubbleMenu editor={editor} /> : null}

      {editMention ? (
        <RichMentionEditPopover
          target={editMention}
          label={editLabel}
          onLabelChange={setEditLabel}
          onApply={applyMentionRename}
          onRemove={removeMentionNode}
          onClose={() => setEditMention(null)}
        />
      ) : null}
    </span>
  );
}
