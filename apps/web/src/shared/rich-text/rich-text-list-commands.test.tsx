// @vitest-environment jsdom
import { Editor } from '@tiptap/react';
import { describe, expect, it, vi } from 'vitest';

import {
  createRichTextExtensions,
  plainTextToParagraphNodes,
  toggleSmartList,
} from './rich-text-extensions.js';
import { isExternalHtmlListPaste } from './rich-text-paste.js';

/** Создаёт живой экземпляр Tiptap-редактора с профилем чата или документа для тестов команд списка. */
function mountEditor(content: unknown, profile: 'chat' | 'document' = 'chat') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createRichTextExtensions({ profile }),
    content: content as never,
  });
  return {
    editor,
    cleanup: () => {
      editor.destroy();
      host.remove();
    },
  };
}

/** Строит один абзац с несколькими строками, разделёнными `hardBreak` (как при `Shift+Enter` в чате). */
function hardBreakParagraph(lines: readonly string[]) {
  const content: Record<string, unknown>[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) content.push({ type: 'hardBreak' });
    if (line.length > 0) content.push({ type: 'text', text: line });
  });
  return { type: 'paragraph', content };
}

describe('toggleSmartList — разбиение hardBreak-строк в пункты списка (#2005)', () => {
  it('выделение 10 строк через hardBreak и нажатие «Нумерованный список» создаёт 10 отдельных пунктов', () => {
    const lines = Array.from({ length: 10 }, (_, idx) => `Строка ${idx + 1}`);
    const { editor, cleanup } = mountEditor({
      type: 'doc',
      content: [hardBreakParagraph(lines)],
    });
    try {
      editor.commands.selectAll();
      expect(toggleSmartList(editor, 'orderedList')).toBe(true);

      const items = Array.from(editor.view.dom.querySelectorAll('ol > li'));
      expect(items).toHaveLength(10);
      expect(items.map((el) => el.textContent?.trim())).toEqual(lines);

      // Один Ctrl+Z откатывает и список, и разбиение целиком за один шаг.
      expect(editor.commands.undo()).toBe(true);
      expect(editor.view.dom.querySelector('ol')).toBeNull();
      expect(editor.view.dom.querySelectorAll('p')).toHaveLength(1);
      expect(editor.view.dom.querySelectorAll('br')).toHaveLength(9);
    } finally {
      cleanup();
    }
  });

  it('частичное выделение строк 2..4 из 5 оставляет строки 1 и 5 обычным текстом', () => {
    const { editor, cleanup } = mountEditor({
      type: 'doc',
      content: [hardBreakParagraph(['Первая', 'Вторая', 'Третья', 'Четвёртая', 'Пятая'])],
    });
    try {
      const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '\n');
      expect(fullText).toContain('Вторая');

      // Выделяем диапазон от «Вторая» до конца «Четвёртая».
      let from = 1;
      let to = 1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Вторая') from = pos;
        if (node.isText && node.text === 'Четвёртая') to = pos + node.nodeSize;
      });
      editor.commands.setTextSelection({ from, to });

      expect(toggleSmartList(editor, 'orderedList')).toBe(true);

      const topChildren = Array.from(editor.view.dom.children);
      expect(topChildren.map((el) => el.tagName)).toEqual(['P', 'OL', 'P']);
      expect(topChildren[0]?.textContent).toBe('Первая');
      expect(topChildren[2]?.textContent).toBe('Пятая');
      const items = Array.from(topChildren[1]!.querySelectorAll('li')).map((el) =>
        el.textContent?.trim(),
      );
      expect(items).toEqual(['Вторая', 'Третья', 'Четвёртая']);
    } finally {
      cleanup();
    }
  });

  it('курсор без выделения в многострочном абзаце оборачивает только текущую строку', () => {
    const { editor, cleanup } = mountEditor({
      type: 'doc',
      content: [hardBreakParagraph(['До', 'Средняя', 'После'])],
    });
    try {
      let midPos = 1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Средняя') midPos = pos + 2;
      });
      editor.commands.setTextSelection(midPos);

      expect(toggleSmartList(editor, 'bulletList')).toBe(true);

      const topChildren = Array.from(editor.view.dom.children);
      expect(topChildren.map((el) => el.tagName)).toEqual(['P', 'UL', 'P']);
      expect(topChildren[0]?.textContent).toBe('До');
      expect(topChildren[1]?.querySelectorAll('li')).toHaveLength(1);
      expect(topChildren[1]?.textContent?.trim()).toBe('Средняя');
      expect(topChildren[2]?.textContent).toBe('После');
    } finally {
      cleanup();
    }
  });

  it('сохраняет марки (жирный) и пропускает пустые строки между выделенными строками', () => {
    const { editor, cleanup } = mountEditor({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Жирный пункт', marks: [{ type: 'bold' }] },
            { type: 'hardBreak' },
            { type: 'hardBreak' },
            { type: 'text', text: 'Второй пункт' },
          ],
        },
      ],
    });
    try {
      editor.commands.selectAll();
      expect(toggleSmartList(editor, 'orderedList')).toBe(true);

      const items = Array.from(editor.view.dom.querySelectorAll('ol > li'));
      expect(items).toHaveLength(2);
      expect(items[0]?.querySelector('strong')?.textContent).toBe('Жирный пункт');
      expect(items[1]?.textContent?.trim()).toBe('Второй пункт');

      // Переключение типа активного списка (нумерованный → маркированный) и выключение.
      expect(toggleSmartList(editor, 'bulletList')).toBe(true);
      expect(editor.view.dom.querySelectorAll('ul > li')).toHaveLength(2);
      expect(toggleSmartList(editor, 'bulletList')).toBe(true);
      expect(editor.view.dom.querySelector('ul')).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('работает в документном профиле для taskList и корректно склеивает смешанное выделение', () => {
    const { editor, cleanup } = mountEditor(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Обычный абзац' }] },
          hardBreakParagraph(['Пункт А', 'Пункт Б']),
        ],
      },
      'document',
    );
    try {
      editor.commands.selectAll();
      expect(toggleSmartList(editor, 'taskList')).toBe(true);
      const items = Array.from(editor.view.dom.querySelectorAll('ul[data-type="taskList"] > li'));
      expect(items).toHaveLength(3);
      expect(items.map((el) => el.querySelector('p')?.textContent?.trim())).toEqual([
        'Обычный абзац',
        'Пункт А',
        'Пункт Б',
      ]);
    } finally {
      cleanup();
    }
  });

  it('возвращает false при отсутствии editor', () => {
    expect(toggleSmartList(null, 'orderedList')).toBe(false);
    expect(toggleSmartList(undefined, 'bulletList')).toBe(false);
  });

  it('Ctrl+A (AllSelection) с несколькими абзацами и blockquote не теряет строки и не шлёт warning ProseMirror', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { editor, cleanup } = mountEditor({
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Цитата' }] }],
          },
          hardBreakParagraph(['С1', 'С2']),
        ],
      });
      try {
        editor.commands.selectAll();
        expect(toggleSmartList(editor, 'orderedList')).toBe(true);
        const items = Array.from(editor.view.dom.querySelectorAll('ol > li')).map((el) =>
          el.textContent?.trim(),
        );
        expect(items).toContain('С1');
        expect(items).toContain('С2');
        expect(items.every((txt) => Boolean(txt))).toBe(true);
      } finally {
        cleanup();
      }

      const multi = mountEditor({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'До' }] },
          hardBreakParagraph(['С1', 'С2']),
          { type: 'paragraph', content: [{ type: 'text', text: 'После' }] },
        ],
      });
      try {
        multi.editor.commands.selectAll();
        expect(toggleSmartList(multi.editor, 'orderedList')).toBe(true);
        const items = Array.from(multi.editor.view.dom.querySelectorAll('ol > li')).map((el) =>
          el.textContent?.trim(),
        );
        expect(items).toEqual(['До', 'С1', 'С2', 'После']);
      } finally {
        multi.cleanup();
      }

      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('isExternalHtmlListPaste и plainTextToParagraphNodes (#2005)', () => {
  it('распознаёт внешние HTML-списки и не трогает внутренний копипаст ProseMirror и HTML-таблицы', () => {
    expect(isExternalHtmlListPaste('<ol><li>10. Смета</li></ol>', '10. Смета')).toBe(true);
    expect(isExternalHtmlListPaste('<ul><li>Пункт</li></ul>', '- Пункт')).toBe(true);
    expect(
      isExternalHtmlListPaste('<ol data-pm-slice="1 1 []"><li>Пункт</li></ol>', '1. Пункт'),
    ).toBe(false);
    expect(
      isExternalHtmlListPaste(
        '<table><tr><td><ul><li>Пункт в ячейке</li></ul></td></tr></table>',
        'Пункт в ячейке',
      ),
    ).toBe(false);
    expect(isExternalHtmlListPaste('<p><b>Жирный</b></p>', 'Жирный')).toBe(false);
    expect(isExternalHtmlListPaste('<ol><li>1</li></ol>', '   ')).toBe(false);
  });

  it('разбивает plain-text на абзацы по пустой строке и hardBreak по одиночному переносу', () => {
    const nodes = plainTextToParagraphNodes('ОТСЮДА\r\n10. 1257-ССР-1\r\n\r\n11. ВОС-1');
    expect(nodes).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'ОТСЮДА' },
          { type: 'hardBreak' },
          { type: 'text', text: '10. 1257-ССР-1' },
        ],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '11. ВОС-1' }],
      },
    ]);
  });
});
