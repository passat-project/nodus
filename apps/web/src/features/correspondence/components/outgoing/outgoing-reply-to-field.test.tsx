// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  OutgoingReplyToField,
  replySubjectOf,
  uploadOutgoingDraftFiles,
} from './outgoing-reply-to-field.js';

const apiUploadMock = vi.fn();
vi.mock('../../../../shared/api-client.js', () => ({
  apiUpload: (...args: unknown[]) => apiUploadMock(...args),
}));

vi.mock('../../../../shared/api/letters-list.js', () => ({
  useLettersInfinite: () => ({
    data: {
      pages: [
        {
          items: [
            {
              id: 'l-in-1',
              regNumber: 'Вх-2026/9',
              regDate: '2026-12-01',
              subject: 'Запрос по договору',
              counterparty: { id: 'cp-1', name: 'ООО Заказчик', archivedAt: null },
              confidential: false,
            },
          ],
        },
      ],
    },
  }),
  letterRows: (data: { pages?: { items: unknown[] }[] } | undefined) =>
    data?.pages?.flatMap((p) => p.items) ?? [],
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('OutgoingReplyToField и хелперы черновика исходящего (#464)', () => {
  it('выбирает письмо из поиска и очищает выбор', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <OutgoingReplyToField value={null} locked={false} disabled={false} onChange={onChange} />,
    );

    const searchInput = screen.getByPlaceholderText(ui.letters.relations.targetPlaceholder);
    fireEvent.focus(searchInput);
    fireEvent.click(screen.getByText('Вх-2026/9'));
    expect(onChange).toHaveBeenCalledWith({
      id: 'l-in-1',
      regNumber: 'Вх-2026/9',
      subject: 'Запрос по договору',
      confidential: false,
    });

    rerender(
      <OutgoingReplyToField
        value={{
          id: 'l-in-1',
          regNumber: 'Вх-2026/9',
          subject: 'Запрос по договору',
          confidential: false,
        }}
        locked={false}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('replySubjectOf и uploadOutgoingDraftFiles формируют тему и догружают файлы черновика', async () => {
    const base = {
      id: 'l-out',
      theirNumber: '15/А',
      theirDate: '2026-11-20',
      regNumber: null,
      regDate: null,
      subject: 'По акту',
    } as unknown as LetterDetail;
    expect(replySubjectOf(base)).toBe('На № 15/А от 20.11.2026. По акту');

    apiUploadMock.mockResolvedValue(base);
    const main = new File(['pdf'], 'main.pdf', { type: 'application/pdf' });
    const att = new File(['txt'], 'annex.txt', { type: 'text/plain' });
    const res = await uploadOutgoingDraftFiles(base, main, [att]);
    expect(res).toBe(base);
    expect(apiUploadMock).toHaveBeenCalledTimes(2);
    expect(apiUploadMock).toHaveBeenNthCalledWith(
      1,
      `/letters/${base.id}/attachments`,
      expect.any(FormData),
      { mswBypassIfLive: 'letters' },
    );
  });
});
