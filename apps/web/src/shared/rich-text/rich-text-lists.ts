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
