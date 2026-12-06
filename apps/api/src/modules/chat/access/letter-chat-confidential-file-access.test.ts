import { describe, expect, it, vi } from 'vitest';

import { LetterChatConfidentialFileAccess } from './letter-chat-confidential-file-access.js';

describe('LetterChatConfidentialFileAccess (ADR-0050, #1250)', () => {
  it('не вмешивается в обычные чаты и беседы неконфиденциальных писем', async () => {
    const repo = {
      letterIdsByFileId: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['letter-open']),
    };
    const letters = {
      textDeniedLetterIds: vi.fn(async () => new Set<string>()),
    };
    const access = new LetterChatConfidentialFileAccess(repo as never, letters as never);

    expect(await access.isTextDenied('file-regular')).toBe(false);
    expect(await access.check('file-open-letter')).toBeNull();
    expect(letters.textDeniedLetterIds).toHaveBeenCalledWith(['letter-open']);
  });

  it('выставляет textDenied=true и блокирует фоновый OCR для вложений чата конфиденциального письма', async () => {
    const repo = {
      letterIdsByFileId: vi.fn(async () => ['letter-secret']),
    };
    const letters = {
      textDeniedLetterIds: vi.fn(async () => new Set(['letter-secret'])),
    };
    const access = new LetterChatConfidentialFileAccess(repo as never, letters as never);

    expect(await access.isTextDenied('file-secret')).toBe(true);
    expect(await access.check('file-secret')).toEqual({
      canView: false,
      canEdit: false,
      textDenied: true,
    });
  });
});
