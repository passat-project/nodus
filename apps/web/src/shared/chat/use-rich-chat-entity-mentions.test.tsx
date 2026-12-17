// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Editor } from '@tiptap/react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { createRichTextExtensions } from '../rich-text/rich-text-extensions.js';
import { insertMentionIntoComposer } from './composer-insert-registry.js';
import { useRichChatEntityMentions } from './use-rich-chat-entity-mentions.js';

/**
 * Реальный target хука `useRichChatEntityMentions` (#1560): вставка через
 * `insertMentionIntoComposer` кладёт чип `nodusMention` в документ TipTap
 * (клик по имени автора пузыря → упоминание в композере).
 */

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function makeChatEditor(content = '') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = new Editor({
    element: el,
    extensions: createRichTextExtensions({ profile: 'chat' }),
    content,
    contentType: 'markdown',
  });
  return {
    editor,
    destroy: () => {
      editor.destroy();
      el.remove();
    },
  };
}

afterEach(cleanup);

describe('useRichChatEntityMentions: insertMention target (#1560)', () => {
  it('вставляет чип nodusMention в документ по клику-реестру', () => {
    const { editor, destroy } = makeChatEditor('текст');
    function Harness(): null {
      useRichChatEntityMentions({ editor, focusId: 'conversation:test-1' });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );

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
    destroy();
  });
});
