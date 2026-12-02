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

const useLettersInfiniteMock = vi.fn();
vi.mock('../../../../shared/api/letters-list.js', () => ({
  useLettersInfinite: (...args: unknown[]) => useLettersInfiniteMock(...args),
  letterRows: (data: { pages?: { items: unknown[] }[] } | undefined) =>
    data?.pages?.flatMap((p) => p.items) ?? [],
}));

vi.mock('../../../../shared/counterparties/counterparty-combobox.js', () => ({
  CounterpartyCombobox: ({ ariaLabel }: { ariaLabel: string }) => (
    <input aria-label={ariaLabel} readOnly />
  ),
}));

vi.mock('../../../../shared/ui/project-picker.js', () => ({
  ProjectPicker: ({ ariaLabel }: { ariaLabel: string }) => (
    <input aria-label={ariaLabel} readOnly />
  ),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('OutgoingReplyToField и хелперы черновика исходящего (#464)', () => {
  it('открывает боковую панель, раскрывает фильтры по воронке, выбирает письмо и очищает выбор', () => {
    useLettersInfiniteMock.mockReturnValue({
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      data: {
        pages: [
          {
            items: [
              {
                id: 'l-in-1',
                regNumber: 'Вх-2026/9',
                regDate: '2026-12-01',
                subject: 'Запрос по договору',
                stage: { id: 's-1', name: 'В работе', color: 'blue' },
                counterparty: { id: 'cp-1', name: 'ООО Заказчик' },
                project: { id: 'pr-1', code: 'П-1', name: 'Жилой дом' },
                theirNumber: '12/А',
                confidential: false,
              },
            ],
          },
        ],
      },
    });

    const onChange = vi.fn();
    const onPickMeta = vi.fn();
    const { rerender } = render(
      <OutgoingReplyToField
        value={null}
        locked={false}
        disabled={false}
        onChange={onChange}
        onPickMeta={onPickMeta}
      />,
    );

    fireEvent.click(screen.getByText(ui.letters.outgoing.replyPickerPlaceholder));

    // По воронке раскрывается блок фильтров с «Только без ответа» и сбросом.
    const funnel = screen.getByRole('button', { name: ui.letters.outgoing.replyPickerFilters });
    expect(funnel.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(funnel);
    expect(funnel.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(ui.letters.outgoing.replyPickerOnlyUnanswered)).toBeTruthy();

    fireEvent.click(screen.getByText(ui.letters.outgoing.replyPickerResetFilters));
    expect(useLettersInfiniteMock).toHaveBeenLastCalledWith(
      'incoming',
      expect.objectContaining({ preset: undefined, counterpartyId: undefined }),
      { enabled: true },
    );

    fireEvent.click(screen.getByText('Вх-2026/9'));
    expect(onChange).toHaveBeenCalledWith({
      id: 'l-in-1',
      regNumber: 'Вх-2026/9',
      subject: 'Запрос по договору',
      confidential: false,
    });
    expect(onPickMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'l-in-1',
        counterparty: { id: 'cp-1', name: 'ООО Заказчик' },
        projectId: 'pr-1',
      }),
    );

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
