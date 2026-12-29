import type { Editor } from '@tiptap/react';

import { markEscapePassthrough } from '../lib/overlay-layers.js';
import { useChatDrafts } from './chat-drafts.js';
import { detectEntityMentionQuery, detectMentionQuery } from './composer-mentions.js';
import { useForwardPending } from './forward-pending.js';
import { RichMentionEditPopover, type MentionEditTarget } from './rich-chat-mention-popover.js';
import { hasSelectionAncestor } from './rich-chat-table-paste.js';
import { isNewlineShortcut, isSendShortcut } from './send-keys.js';

export { RichMentionEditPopover, type MentionEditTarget };

/** Определяет активный запрос сущности (`++` или `@@`) прямо перед кареткой в ProseMirror (#1395). */
export function detectEditorEntityMentionQuery(editor: Editor): {
  trigger: '++' | '@@';
  query: string;
  from: number;
  to: number;
  start: number;
} | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  if (editor.isActive('codeBlock') || editor.isActive('code')) return null;
  const blockText = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
  const hit = detectEntityMentionQuery(blockText, $from.parentOffset);
  if (!hit) return null;
  const delta = $from.parentOffset - hit.start;
  return {
    trigger: hit.trigger,
    query: hit.query,
    from: selection.from - delta,
    to: selection.from,
    start: selection.from - delta,
  };
}

/** Определяет активный запрос `@упоминания` прямо перед кареткой в ProseMirror. */
export function detectEditorMentionQuery(editor: Editor): {
  query: string;
  from: number;
  to: number;
  start: number;
} | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  if (editor.isActive('codeBlock') || editor.isActive('code')) return null;
  const blockText = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
  const hit = detectMentionQuery(blockText, $from.parentOffset);
  if (!hit) return null;
  const delta = $from.parentOffset - hit.start;
  return {
    query: hit.query,
    from: selection.from - delta,
    to: selection.from,
    start: selection.from - delta,
  };
}

/** Находит узел `nodusMention` по клику на `.rt-mention-chip` в ProseMirror. */
export function resolveMentionClickTarget(
  view: Editor['view'],
  pos: number,
  event: MouseEvent,
): MentionEditTarget | null {
  const target = event.target instanceof HTMLElement ? event.target : null;
  const chip = target?.closest<HTMLElement>('.rt-mention-chip');
  if (!chip) return null;
  const resolvedPos = view.posAtDOM(chip, 0);
  const nodeAt = view.state.doc.nodeAt(resolvedPos) ?? view.state.doc.nodeAt(pos);
  if (nodeAt?.type.name !== 'nodusMention') return null;
  const nodePos =
    view.state.doc.nodeAt(resolvedPos)?.type.name === 'nodusMention' ? resolvedPos : pos;
  return {
    pos: nodePos,
    id: String(nodeAt.attrs.id ?? ''),
    label: String(nodeAt.attrs.label ?? ''),
    rect: chip.getBoundingClientRect(),
  };
}

/** Обновляет подпись или удаляет узел `nodusMention` по позиции в документе. */
export function applyMentionNodeEdit(editor: Editor, pos: number, nextLabel: string | null): void {
  // Вырезаем `]` и переводы строк: иначе сломается грамматика `@[label](user:id)` (security-ревью #720).
  const trimmed = (nextLabel ?? '').replace(/[\]\r\n]+/g, ' ').trim();
  if (!trimmed) {
    editor
      .chain()
      .focus()
      .deleteRange({ from: pos, to: pos + 1 })
      .run();
    return;
  }
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const node = tr.doc.nodeAt(pos);
      if (node?.type.name !== 'nodusMention') return false;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, label: trimmed });
      return true;
    })
    .run();
}

export interface RichChatKeyContext {
  focusId: string;
  onSubmit: () => void;
  /** Единый перенос строки Tiptap (`editor.commands.setHardBreak`, #2005) — одинаково с Shift+Enter. */
  onHardBreak?: () => void;
  onEditLast?: () => void;
  hasReply: boolean;
  hasEdit: boolean;
  pendingForward: boolean;
  mention: {
    open: boolean;
    count: number;
    active: number;
    setActive: (i: number) => void;
    pick: (i: number) => void;
    dismiss: () => void;
  };
  stickerSuggest?: {
    open: boolean;
    count: number;
    active: number | null;
    setActive: (i: number | null) => void;
    pick: (i: number) => void;
    dismiss: () => void;
  };
}

/**
 * Клавиатурный конвейер ProseMirror для `RichChatField` (#720, I5-выделение):
 * IME-защита, перенос строки по `Ctrl/Meta/Alt+Enter`, автокомплит `@упоминаний`,
 * плашка стикеров, отправка по `Enter` вне списков/кода, Esc-каскад и `↑`-правка.
 */
export function handleRichChatKeyDown(
  view: Editor['view'],
  event: KeyboardEvent,
  ctx: RichChatKeyContext,
): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  const { $from } = view.state.selection;
  const inTable = hasSelectionAncestor($from, ['tableCell', 'tableHeader']);

  // Внутри ячейки таблицы Ctrl+Enter / Cmd+Enter отправляет сообщение, а Enter переносит строку.
  if (
    inTable &&
    event.key === 'Enter' &&
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    !event.altKey
  ) {
    event.preventDefault();
    ctx.onSubmit();
    return true;
  }

  if (isNewlineShortcut(event)) {
    event.preventDefault();
    // Единый путь переноса строки с Shift+Enter (Tiptap HardBreak.setHardBreak, #2005):
    // сбрасывает non-splittable марки (`link`), чтобы текст на новой строке не наследовал ссылку.
    if (ctx.onHardBreak) {
      ctx.onHardBreak();
      return true;
    }
    const hardBreak = view.state.schema.nodes.hardBreak;
    if (hardBreak) {
      const tr = view.state.tr.replaceSelectionWith(hardBreak.create(), false);
      const linkMark = view.state.schema.marks.link;
      if (linkMark) tr.removeStoredMark(linkMark);
      view.dispatch(tr.scrollIntoView());
    }
    return true;
  }

  if (ctx.mention.open) {
    if (event.key === 'ArrowDown' && ctx.mention.count > 0) {
      event.preventDefault();
      ctx.mention.setActive((ctx.mention.active + 1) % ctx.mention.count);
      return true;
    }
    if (event.key === 'ArrowUp' && ctx.mention.count > 0) {
      event.preventDefault();
      ctx.mention.setActive((ctx.mention.active - 1 + ctx.mention.count) % ctx.mention.count);
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && ctx.mention.count > 0) {
      event.preventDefault();
      ctx.mention.pick(ctx.mention.active);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      ctx.mention.dismiss();
      return true;
    }
  }

  const st = ctx.stickerSuggest;
  if (st?.open) {
    if (event.key === 'Escape') {
      event.preventDefault();
      st.dismiss();
      return true;
    }
    if (event.key === 'ArrowRight' && st.count > 0) {
      event.preventDefault();
      st.setActive(st.active === null ? 0 : (st.active + 1) % st.count);
      return true;
    }
    if (event.key === 'ArrowLeft' && st.count > 0) {
      event.preventDefault();
      st.setActive(st.active === null ? st.count - 1 : (st.active - 1 + st.count) % st.count);
      return true;
    }
    if (event.key === 'Enter' && st.active !== null && !event.shiftKey) {
      event.preventDefault();
      st.pick(st.active);
      return true;
    }
  }

  if (isSendShortcut(event)) {
    const inCode = $from.parent.type.name === 'codeBlock';
    const inList = hasSelectionAncestor($from, ['listItem']);
    if (!inCode && !inList && !inTable) {
      event.preventDefault();
      ctx.onSubmit();
      return true;
    }
    return false;
  }

  if (event.key === 'Escape') {
    const store = useChatDrafts.getState();
    if (ctx.pendingForward) {
      event.preventDefault();
      useForwardPending.getState().clear(ctx.focusId);
      return true;
    }
    if (ctx.hasReply) {
      event.preventDefault();
      store.cancelReply(ctx.focusId);
      return true;
    }
    if (ctx.hasEdit) {
      event.preventDefault();
      store.cancelEdit(ctx.focusId);
      return true;
    }
    markEscapePassthrough(event); // обходим принудительный preventDefault в prosemirror-view (#1311)
    return false;
  }

  if (
    event.key === 'ArrowUp' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !inTable &&
    view.state.doc.childCount === 1 &&
    view.state.doc.firstChild?.type.name === 'paragraph' &&
    view.state.doc.textContent.length === 0 &&
    !ctx.hasEdit &&
    !ctx.hasReply &&
    !ctx.pendingForward &&
    ctx.onEditLast
  ) {
    event.preventDefault();
    ctx.onEditLast();
    return true;
  }

  return false;
}
