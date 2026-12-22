import { BulletList } from '@tiptap/extension-list';
import { wrappingInputRule } from '@tiptap/react';

/**
 * Автозамена маркированного списка только по `- ` и `* ` (#1753):
 * в Nodus одиночный `+` открывает упоминания людей, а `++` — ссылки на сущности,
 * и пользователи часто начинают сообщение с `+ ` как буквального плюса («+ ещё момент»).
 * Поведение совпадает со Slack: `- ` и `* ` создают список, `+ ` остаётся текстом.
 */
export const NODUS_BULLET_LIST_INPUT_REGEX = /^\s*([-*])\s$/;

const TEXT_STYLE_NAME = 'textStyle';

/**
 * Переопределение `BulletList` из `@tiptap/extension-list`: отключает автозамену `+ `,
 * сохраняя `- `, `* `, кнопку на панели, `Mod-Shift-8` и парсинг существующего Markdown.
 */
export const NodusBulletList = BulletList.extend({
  addInputRules() {
    const keep = this.options.keepMarks || this.options.keepAttributes;
    const rule = keep
      ? wrappingInputRule({
          find: NODUS_BULLET_LIST_INPUT_REGEX,
          type: this.type,
          keepMarks: this.options.keepMarks,
          keepAttributes: this.options.keepAttributes,
          getAttributes: () => this.editor.getAttributes(TEXT_STYLE_NAME),
          editor: this.editor,
        })
      : wrappingInputRule({
          find: NODUS_BULLET_LIST_INPUT_REGEX,
          type: this.type,
        });
    return [rule];
  },
});

const LEADING_PLUS_LIST_RE = /^(\s*(?:>\s?)*)\+([ \t])/;
const FENCE_RE = /^\s*(?:```|~~~)/;

/**
 * Экранирует буквальный маркер `+ ` в начале строки или внутри цитаты `> + `
 * (вне fenced-блоков кода) при сериализации Markdown (`+ текст` → `\+ текст`, #1753),
 * чтобы `remark-gfm` при показе и `marked` при повторной правке не превратили строку
 * в `<ul>`. Двойной плюс (`++текст++`, `++задача`) не затрагивается.
 */
export function escapeLeadingPlusListLines(markdown: string): string {
  if (!markdown || !markdown.includes('+')) return markdown;
  const lines = markdown.split('\n');
  let inFence = false;
  return lines
    .map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(LEADING_PLUS_LIST_RE, '$1\\+$2');
    })
    .join('\n');
}
