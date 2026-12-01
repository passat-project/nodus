// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { TaskResultView } from './task-result-view.js';

vi.mock('../chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => ({
    data: {
      items: [
        {
          id: 'm1',
          attachments: [
            { id: 'a1', kind: 'image', name: 'one.jpg' },
            { id: 'a2', kind: 'file', name: 'two.pdf' },
          ],
        },
        {
          id: 'm2',
          attachments: [
            { id: 'b1', kind: 'file', name: 'three.txt' },
            { id: 'b2', kind: 'image', name: 'four.png' },
          ],
        },
      ] as ChatMessage[],
    },
  }),
}));

vi.mock('../files/viewer-host.js', () => ({
  useViewerHost: () => ({ open: vi.fn() }),
}));

describe('TaskResultView: выбранные файлы (#965)', () => {
  it('в сообщении с выбором показывает только выбранные, без выбора — все', () => {
    render(
      <TaskResultView
        result={{ text: 'Итог', messageIds: ['m1', 'm2'], attachmentIds: ['a2'] }}
        conversationId="c1"
      />,
    );
    expect(screen.getByText('two.pdf')).toBeTruthy();
    expect(screen.queryByText('one.jpg')).toBeNull();
    expect(screen.getByText('three.txt')).toBeTruthy();
    expect(screen.getByText('four.png')).toBeTruthy();
  });
});
