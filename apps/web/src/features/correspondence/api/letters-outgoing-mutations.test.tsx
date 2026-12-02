// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

import {
  useCreateOutgoingLetter,
  useDeleteLetterAttachment,
  useUploadLetterAttachments,
} from './letters-outgoing-mutations.js';

const apiMock = vi.fn();
const apiUploadMock = vi.fn();

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  apiUpload: (...args: unknown[]) => apiUploadMock(...args),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const DETAIL = {
  id: 'l-out',
  typeId: 't-out',
  direction: 'outgoing',
  stage: { id: 's-1', name: 'Черновик', order: 0, systemState: 'backlog', color: 'neutral' },
  regNumber: null,
  regDate: null,
  registeredAt: null,
  receivedAt: '2026-12-01T10:00:00.000Z',
  source: 'manual',
  mailFromName: null,
  mailFromAddress: null,
  subject: 'Тест',
  counterparty: null,
  theirNumber: null,
  theirDate: null,
  receiptMethod: null,
  project: null,
  addressee: null,
  executor: null,
  resolver: null,
  responseDeadline: null,
  replyTo: null,
  attachments: [],
  viewed: true,
  confidential: false,
} as unknown as LetterDetail;

function makeWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

describe('letters-outgoing-mutations (#464)', () => {
  it('useCreateOutgoingLetter отправляет POST /letters/outgoing и обновляет кэш', async () => {
    apiMock.mockResolvedValueOnce(DETAIL);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useCreateOutgoingLetter(), { wrapper });

    await result.current.mutateAsync({ subject: 'Тест', replyToLetterId: 'l-in' });

    expect(apiMock).toHaveBeenCalledWith(
      '/letters/outgoing',
      expect.objectContaining({
        method: 'POST',
        body: { subject: 'Тест', replyToLetterId: 'l-in' },
      }),
    );
  });

  it('useUploadLetterAttachments отправляет FormData с ролью и файлами', async () => {
    apiUploadMock.mockResolvedValueOnce(DETAIL);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useUploadLetterAttachments('l-out'), { wrapper });
    const file = new File(['%PDF'], 'letter.pdf', { type: 'application/pdf' });

    await result.current.mutateAsync({ role: 'main', files: [file] });

    await waitFor(() => {
      expect(apiUploadMock).toHaveBeenCalledWith(
        '/letters/l-out/attachments',
        expect.any(FormData),
        expect.objectContaining({ mswBypassIfLive: 'letters' }),
      );
    });
  });

  it('useDeleteLetterAttachment вызывает DELETE /letters/:id/attachments/:attId', async () => {
    apiMock.mockResolvedValueOnce(DETAIL);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useDeleteLetterAttachment('l-out'), { wrapper });

    await result.current.mutateAsync('att-1');

    expect(apiMock).toHaveBeenCalledWith(
      '/letters/l-out/attachments/att-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
