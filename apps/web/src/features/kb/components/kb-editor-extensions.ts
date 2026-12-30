import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';

import {
  NodusBulletList,
  NodusFormattingShortcuts,
  NodusHighlight,
  NodusKeepDragSelection,
  NodusOrderedList,
  NodusParagraph,
  NodusTextColor,
  NodusUnderline,
} from '../../../shared/rich-text/rich-text-extensions.js';
import { KbCallout } from './kb-callout-extension.js';
import { createKbSafeImageExtension } from './kb-safe-image-extension.js';

/**
 * Собирает набор расширений Tiptap v3 для редактора статей БЗ (#1208, #2005).
 * Вынесено из `kb-editor.tsx` по правилу I5 (≤ 300 строк).
 */
export function createKbEditorExtensions(
  isAllowedImageUrl: (src: string) => boolean,
  placeholder: string,
) {
  return [
    StarterKit.configure({
      underline: false,
      paragraph: false,
      bulletList: false,
      orderedList: false,
      link: { openOnClick: false, autolink: true },
    }),
    NodusParagraph,
    NodusBulletList,
    NodusOrderedList,
    Markdown.configure({ markedOptions: { gfm: true, breaks: false } }),
    NodusUnderline,
    NodusTextColor,
    NodusHighlight,
    NodusFormattingShortcuts,
    NodusKeepDragSelection,
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    createKbSafeImageExtension(isAllowedImageUrl).configure({
      inline: false,
      allowBase64: false,
    }),
    Placeholder.configure({ placeholder }),
    KbCallout,
  ];
}
