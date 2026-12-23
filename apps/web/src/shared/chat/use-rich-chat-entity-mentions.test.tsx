// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Editor } from '@tiptap/react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createRichTextExtensions } from '../rich-text/rich-text-extensions.js';
import { insertMentionIntoComposer } from './composer-insert-registry.js';
import { useRichChatEntityMentions } from './use-rich-chat-entity-mentions.js';
// focus() чейна дёргает scrollIntoView и меряет Range-прямоугольники —
// jsdom не реализует ни то, ни другое.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  const rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 } as DOMRect;
  Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList);
  Range.prototype.getBoundingClientRect = vi.fn(() => rect);
});

/**
 * Реальный target хука `useRichChatEntityMentions` (#1560): вставка через
 * `insertMentionIntoComposer` кладёт чип `nodusMention` в документ TipTap
 * (клик по имени автора пузыря → упоминание в композере).
 */

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const editorCleanups: Array<() => void> = [];

function makeChatEditor(content = '') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = new Editor({
    element: el,
    extensions: createRichTextExtensions({ profile: 'chat' }),
    content,
    contentType: 'markdown',
  });
  editorCleanups.push(() => {
    editor.destroy();
    el.remove();
  });
  return { editor };
}

afterEach(() => {
  while (editorCleanups.length > 0) editorCleanups.pop()?.();
  cleanup();
});

describe('useRichChatEntityMentions: insertMention target (#1560)', () => {
  it('вставляет чип nodusMention в документ по клику-реестру', () => {
    const { editor } = makeChatEditor('текст');
    function Harness(): null {
      useRichChatEntityMentions({ editor, focusId: 'conversation:test-1' });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    // Каретка в конец — слева непробельный символ: ведущий пробел добавится.
    editor.commands.focus('end');

    expect(
      insertMentionIntoComposer('conversation:test-1', {
        id: 'author-9',
        label: 'Анна Ночная',
      }),
    ).toBe(true);

    let label = '';
    let count = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'nodusMention') {
        count += 1;
        label = String(node.attrs.label ?? '');
      }
      return true;
    });
    expect(count).toBe(1);
    expect(label).toBe('Анна Ночная');
    // «текст @Анна Ночная» — ведущий пробел ровно один (leafText рендерит чип).
    const full = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', (node) =>
      node.type.name === 'nodusMention' ? `@${String(node.attrs.label ?? '')}` : '',
    );
    expect(full).toContain('текст @Анна Ночная');
  });

  it('после пробела ведущий пробел не дублируется (#1560, ревью #1656 п.7)', () => {
    const { editor } = makeChatEditor('текст ');
    function Harness(): null {
      useRichChatEntityMentions({ editor, focusId: 'conversation:test-1' });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    editor.commands.focus('end');

    insertMentionIntoComposer('conversation:test-1', {
      id: 'author-9',
      label: 'Анна Ночная',
    });

    let count = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'nodusMention') count += 1;
      return true;
    });
    expect(count).toBe(1);
    // РОВНО один пробел между «текст» и чипом (leafText рендерит чип).
    const full = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', (node) =>
      node.type.name === 'nodusMention' ? `@${String(node.attrs.label ?? '')}` : '',
    );
    expect(full).toContain('текст @Анна Ночная');
    expect(full).not.toContain('текст  @Анна Ночная');
  });

  it('NodeSelection на чипе сводится в каретку — чип сохраняется (#1560, ревью #1656)', async () => {
    const { editor } = makeChatEditor('');
    function Harness(): null {
      useRichChatEntityMentions({ editor, focusId: 'conversation:test-1' });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    editor.commands.focus('end');

    // Первый чип (Анна).
    insertMentionIntoComposer('conversation:test-1', { id: 'author-1', label: 'Анна Ночная' });

    // NodeSelection НА чипе Анны (клик по чипу открывал поповер склонения).
    let chipFrom = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'nodusMention') {
        chipFrom = pos;
        return false;
      }
      return true;
    });
    const { NodeSelection } = await import('@tiptap/pm/state');
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, chipFrom)),
    );
    expect(editor.state.selection.empty).toBe(false);
    // Клик по имени второго автора при NodeSelection — оба чипа сохраняются.
    insertMentionIntoComposer('conversation:test-1', { id: 'author-2', label: 'Борис Ночной' });

    let anna = 0;
    let boris = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name !== 'nodusMention') return true;
      if (node.attrs.label === 'Анна Ночная') anna += 1;
      if (node.attrs.label === 'Борис Ночной') boris += 1;
      return true;
    });
    expect(anna).toBe(1);
    expect(boris).toBe(1);
  });

  it('пустой редактор — упоминание без ведущего пробела (#1560, ревью #1656 волна 2)', () => {
    const { editor } = makeChatEditor('');
    function Harness(): null {
      useRichChatEntityMentions({ editor, focusId: 'conversation:test-1' });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    editor.commands.focus('end');

    insertMentionIntoComposer('conversation:test-1', {
      id: 'author-9',
      label: 'Анна Ночная',
    });

    let count = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'nodusMention') count += 1;
      return true;
    });
    expect(count).toBe(1);
    // Первым inline-узлом документа — ЧИП (не текст с ведущим пробелом);
    // label живёт в attrs узла (textContent атома пуст).
    const paragraph = editor.state.doc.content.firstChild;
    const firstInline = paragraph?.content.firstChild;
    expect(firstInline?.type.name).toBe('nodusMention');
    expect(String(firstInline?.attrs.label ?? '')).toBe('Анна Ночная');
  });
});
