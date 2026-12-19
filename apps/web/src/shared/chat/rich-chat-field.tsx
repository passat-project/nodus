import { MESSAGE_TEXT_MAX_LENGTH } from '@nodus/contracts';
import { useCallback, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { cn } from '@nodus/ui/lib/utils';

import { suppressShellContextMenu } from '../desktop/shell-context-menu.js';
import { RichTextBubbleMenu } from '../rich-text/rich-text-bubble-menu.js';
import { createRichTextExtensions } from '../rich-text/rich-text-extensions.js';
import '../rich-text/rich-text.css';
import { emitTyping } from '../socket/typing-emitter.js';
import {
  MentionAutocompletePanel,
  useMentionAutocomplete,
} from './composer-mention-autocomplete.js';
import { EntityMentionAutocompletePanel } from './entity-mention-autocomplete.js';
import { buildEntityLinkPasteContent } from './rich-chat-entity-paste.js';
import {
  hasTableNode,
  isOversizedHtmlTable,
  resolveTablePasteMarkdown,
} from './rich-chat-table-paste.js';
import {
  EMPTY_RICH_CHAT_MENTION_STATE,
  useRichChatEffects,
  type RichChatFieldHandle,
  type RichChatFieldProps,
  type RichChatMentionState,
} from './use-rich-chat-effects.js';
import { useRichChatEntityMentions } from './use-rich-chat-entity-mentions.js';
import {
  applyMentionNodeEdit,
  detectEditorEntityMentionQuery,
  detectEditorMentionQuery,
  handleRichChatKeyDown,
  resolveMentionClickTarget,
  RichMentionEditPopover,
  type MentionEditTarget,
} from './rich-chat-keydown.js';

export type { RichChatFieldHandle };

/**
 * Визуальное поле ввода мессенджера на Tiptap v3 (ADR-0063, #720):
 * расширенный безопасный Markdown, нативные чипы `@упоминаний`, плавающая панель
 * на выделении, клавиатура мессенджера и «вечный курсор».
 */
export function RichChatField({
  focusId,
  conversationId,
  projectId,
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
}: RichChatFieldProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string>(value);
  const [mentionHit, setMentionHit] = useState<ReturnType<typeof detectEditorMentionQuery>>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [editMention, setEditMention] = useState<MentionEditTarget | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const setEntityHitRef = useRef<(hit: ReturnType<typeof detectEditorEntityMentionQuery>) => void>(
    () => {},
  );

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

  const pickMentionRef = useRef<(index: number) => void>(() => {});
  const mentionRef = useRef<RichChatMentionState>(EMPTY_RICH_CHAT_MENTION_STATE);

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
        if (files.length > 0) {
          event.preventDefault();
          callbacksRef.current.onPasteFiles?.(files);
          return true;
        }
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        const html = event.clipboardData?.getData('text/html') ?? '';
        const currentEditor = editorRef.current;
        // Сверхкрупную HTML-таблицу не передаём синхронно в ProseMirror DOMParser (защита от зависания).
        if (isOversizedHtmlTable(html) && currentEditor) {
          event.preventDefault();
          const safePlain = plain.slice(0, MESSAGE_TEXT_MAX_LENGTH);
          if (safePlain)
            currentEditor.chain().focus().insertContent({ type: 'text', text: safePlain }).run();
          return true;
        }
        // Умная вставка таблиц из Markdown-текста (например, ответ ИИ-агента) и TSV.
        // HTML-таблицы (`<table>`) разбирает штатный Tiptap (`Table` extension).
        const tableMarkdown = resolveTablePasteMarkdown(plain, html);
        if (tableMarkdown && currentEditor?.markdown) {
          try {
            const parsed = currentEditor.markdown.parse(tableMarkdown);
            if (
              hasTableNode(parsed) &&
              Array.isArray(parsed.content) &&
              parsed.content.length > 0
            ) {
              event.preventDefault();
              currentEditor.chain().focus().insertContent(parsed.content).run();
              return true;
            }
          } catch {
            // При аномальном вводе/ошибке парсера откатываемся на обычную вставку текста.
            return false;
          }
        }
        // Автоконверсия `Ctrl+V` ссылок `portal://<kind>/<uuid>` и `?cards=` в живой чип (Р1 #1395).
        const pasteNodes = buildEntityLinkPasteContent(plain);
        if (!pasteNodes || !currentEditor) return false;
        event.preventDefault();
        currentEditor.chain().focus().insertContent(pasteNodes).run();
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
          mention: m.entityOpen
            ? {
                open: true,
                count: m.entityCount,
                active: m.entityActive,
                setActive: m.setEntityActive,
                pick: m.pickEntity,
                dismiss: m.dismissEntity,
              }
            : {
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
      const nextEntityHit = detectEditorEntityMentionQuery(current);
      setEntityHitRef.current(nextEntityHit);
      setMentionHit(nextEntityHit ? null : detectEditorMentionQuery(current));
      callbacksRef.current.onChange(md, plain, caret);
      if (callbacksRef.current.conversationId && md.length > 0) {
        emitTyping(callbacksRef.current.conversationId, callbacksRef.current.typingThreadRootId);
      }
    },
    onSelectionUpdate: ({ editor: current }) => {
      const nextEntityHit = detectEditorEntityMentionQuery(current);
      setEntityHitRef.current(nextEntityHit);
      setMentionHit(nextEntityHit ? null : detectEditorMentionQuery(current));
    },
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  const entity = useRichChatEntityMentions({ editor, focusId, projectId });
  setEntityHitRef.current = entity.setEntityHit;

  // Приоритет: если активна панель `++`/`@@` (сущности), панель `@`/`+` (люди) закрыта (Р3 #1395).
  const syntheticText = !entity.entityOpen && mentionHit ? `@${mentionHit.query}` : '';
  const autocomplete = useMentionAutocomplete(conversationId, syntheticText, syntheticText.length);
  const mentionOpen =
    !entity.entityOpen && mentionHit !== null && mentionHit.start !== dismissedStart;
  mentionRef.current = {
    open: mentionOpen,
    hit: mentionHit,
    candidates: autocomplete.candidates,
    active: autocomplete.active,
    setActive: autocomplete.setActive,
    entityOpen: entity.entityOpen,
    entityCount: entity.entitySearch.flat.length,
    entityActive: entity.entityActive,
    setEntityActive: entity.setEntityActive,
    pickEntity: entity.pickEntity,
    dismissEntity: entity.dismissEntity,
  };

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

  useRichChatEffects({
    editor,
    focusId,
    value,
    lastEmittedRef,
    registerFocusOwner,
    onGrownChange,
    anyMentionOpen: mentionOpen || entity.entityOpen,
    onDismissMention: () => {
      if (mentionRef.current.entityOpen) {
        mentionRef.current.dismissEntity();
      } else {
        setDismissedStart(mentionRef.current.hit?.start ?? null);
      }
    },
    callbacksRef,
  });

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
      {entity.entityOpen ? (
        <EntityMentionAutocompletePanel
          groups={entity.entitySearch.groups}
          active={entity.entityActive}
          isLoading={entity.entitySearch.isLoading}
          isError={entity.entitySearch.isError}
          onHover={entity.setEntityActive}
          onPick={entity.pickEntity}
          anchorRef={containerRef as never}
        />
      ) : mentionOpen ? (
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
