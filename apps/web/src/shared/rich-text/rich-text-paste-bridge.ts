/**
 * Лёгкий стартовый мост умной вставки (`Ctrl+V` / `Ctrl+Shift+V`) для редакторов Nodus (#2042).
 *
 * Держит в стартовом чанке только быстрый путь (`Ctrl+Shift+V`, родной буфер Nodus, HTML-таблицы
 * и обычный текст), а полный движок распознавания/нормализации внешнего HTML и сырого Markdown
 * (`rich-text-paste.ts` + `rich-text-paste-normalize.ts`) лениво прогревает в `useEffect` после
 * монтирования редактора.
 */
import type { Editor } from '@tiptap/react';

import { isNodusClipboardHtml } from './rich-text-clipboard.js';
import { plainTextToPasteContent } from './rich-text-list-commands.js';
import type { SmartRichPasteOptions } from './rich-text-paste.js';

/** Минимальный контракт лениво загружаемого движка вставки (`rich-text-paste.ts`). */
interface SmartPasteEngine {
  handleSmartRichPaste: (
    editor: Editor | null | undefined,
    event: Pick<ClipboardEvent, 'preventDefault'>,
    plain: string,
    html: string,
    options?: SmartRichPasteOptions,
  ) => boolean;
}

/** Быстрый признак HTML-таблицы (таблицы всегда идут в штатный Tiptap). */
const HTML_TABLE_TAG_RE = /<table[\s>]/iu;
/** Грубый быстрый детектор вероятного Markdown для холодного пути до прогрева движка. */
const QUICK_MARKDOWN_HINT_RE = /(?:\*\*|\+\+|~~|==|\{(?:c|bg):|\]\(https?:\/\/|```)/u;

let cachedEngine: SmartPasteEngine | null = null;
let enginePromise: Promise<SmartPasteEngine> | null = null;

/** Сбрасывает кэш движка вставки (используется в unit-тестах холодного пути). */
export function resetSmartPasteEngineForTests(): void {
  cachedEngine = null;
  enginePromise = null;
}

/** Лениво прогревает движок умной вставки вне стартового чанка; при сетевой ошибке сбрасывает
 *  кэш промиса, чтобы следующая попытка или деплой смогли повторно загрузить чанк. */
export function preloadSmartPasteEngine(): Promise<SmartPasteEngine> {
  if (cachedEngine) return Promise.resolve(cachedEngine);
  if (!enginePromise) {
    enginePromise = import('./rich-text-paste.js')
      .then((mod) => {
        cachedEngine = { handleSmartRichPaste: mod.handleSmartRichPaste };
        return cachedEngine;
      })
      .catch((err) => {
        enginePromise = null;
        throw err;
      });
  }
  return enginePromise;
}

/**
 * Единая точка входа вставки для всех редакторов Nodus (#2042).
 * После прогрева выполняется полностью синхронно; на холодном пути (первые миллисекунды после
 * монтирования) мгновенно пропускает родной Nodus/таблицы/обычный текст, а внешний HTML или
 * вероятный Markdown перехватывает с проверкой неизменности `editor.state.doc` и откатом на plain.
 */
export function handleSmartRichPaste(
  editor: Editor | null | undefined,
  event: Pick<ClipboardEvent, 'preventDefault'>,
  plain: string,
  html: string,
  options: SmartRichPasteOptions = {},
): boolean {
  if (!editor) return false;

  if (options.plainOnly) {
    if (!plain) return false;
    event.preventDefault();
    editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
    return true;
  }

  if (html && isNodusClipboardHtml(html)) return false;
  if (html && HTML_TABLE_TAG_RE.test(html)) return false;

  if (cachedEngine) {
    return cachedEngine.handleSmartRichPaste(editor, event, plain, html, options);
  }

  if (!html && (!plain || !QUICK_MARKDOWN_HINT_RE.test(plain))) return false;

  event.preventDefault();
  const expectedDoc = editor.state.doc;
  const fallbackPlain = () => {
    if (editor.isDestroyed || editor.state.doc !== expectedDoc || !plain) return;
    editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
  };

  void preloadSmartPasteEngine().then((engine) => {
    if (editor.isDestroyed || editor.state.doc !== expectedDoc) return;
    const handled = engine.handleSmartRichPaste(
      editor,
      { preventDefault: () => {} },
      plain,
      html,
      options,
    );
    if (!handled && plain) {
      editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
    }
  }, fallbackPlain);

  return true;
}
