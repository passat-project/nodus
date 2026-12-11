// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { EditorContent, useEditor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  api: vi.fn(),
}));

vi.mock('../api-client.js', () => ({
  api: h.api,
  ApiError: class ApiError extends Error {
    constructor(
      public code: string,
      message: string,
      public status: number,
    ) {
      super(message);
    }
  },
}));

import { createRichTextExtensions } from './rich-text-extensions.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const LETTER_ID = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = '33333333-3333-4333-8333-333333333333';
const NODE_ID = '44444444-4444-4444-8444-444444444444';

function TestEditor({
  initialMarkdown,
  onMarkdown,
}: {
  initialMarkdown: string;
  onMarkdown?: (md: string) => void;
}) {
  const editor = useEditor({
    extensions: createRichTextExtensions({ profile: 'chat', placeholder: 'Введите...' }),
    content: initialMarkdown,
    contentType: 'markdown',
    onCreate: ({ editor: e }) => {
      onMarkdown?.(e.getMarkdown().trim());
    },
  });
  return <EditorContent editor={editor} />;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('NodusEntityLink Tiptap NodeView (#1395)', () => {
  it('парсит portal://<kind>/<uuid> для всех 4 видов, подтягивает названия и сериализует обратно в Markdown', async () => {
    h.api.mockImplementation(async (path: string) => {
      if (path === `/tasks/${TASK_ID}`) return { id: TASK_ID, title: 'Кровля корпуса А' };
      if (path === `/letters/${LETTER_ID}`) {
        return { id: LETTER_ID, regNumber: 'Вх-2026/15', subject: 'Согласование фасада' };
      }
      if (path === `/projects/${PROJ_ID}`) return { id: PROJ_ID, name: 'ЖК Парковый' };
      if (path === `/projects/nodes/${NODE_ID}`) {
        return { id: NODE_ID, projectId: PROJ_ID, projectName: 'ЖК Парковый', name: 'Раздел КР' };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    const initial = `portal://task/${TASK_ID} portal://letter/${LETTER_ID} portal://project/${PROJ_ID} portal://project_node/${NODE_ID}`;
    let serialized = '';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <TestEditor
          initialMarkdown={initial}
          onMarkdown={(md) => {
            serialized = md;
          }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('Кровля корпуса А')).toBeTruthy());
    await waitFor(() => expect(screen.getByText(/Вх-2026\/15/)).toBeTruthy());
    await waitFor(() => expect(screen.getByText('ЖК Парковый')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Раздел КР')).toBeTruthy());

    expect(serialized).toContain(`portal://task/${TASK_ID}`);
    expect(serialized).toContain(`portal://letter/${LETTER_ID}`);
    expect(serialized).toContain(`portal://project/${PROJ_ID}`);
    expect(serialized).toContain(`portal://project_node/${NODE_ID}`);
  });

  it('при ошибке 404 показывает заглушку без бесконечных повторов', async () => {
    const { ApiError } = await import('../api-client.js');
    h.api.mockRejectedValue(new ApiError('NOT_FOUND', 'Not found', 404));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <TestEditor initialMarkdown={`portal://task/${TASK_ID}`} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText(ui.tasks.linkPreviewUnavailable)).toBeTruthy());
  });
});
