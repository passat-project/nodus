import { describe, expect, it, vi } from 'vitest';

import { LetterChatReaderProvider } from './letter-chat-reader.provider.js';

const LETTER = '00000000-0000-4000-8000-000000000301';

describe('LetterChatReaderProvider.refs (#1408)', () => {
  it('гидратирует тип письма (icon, color) через catalog.typeRefs', async () => {
    const letters = {
      refs: vi
        .fn()
        .mockResolvedValue([
          { id: LETTER, regNumber: 'Вх-2026/101', subject: 'О проекте', typeId: 'ltype-1' },
        ]),
    };
    const catalog = {
      typeRefs: vi.fn().mockResolvedValue([
        {
          id: 'ltype-1',
          code: 'incoming',
          category: 'letter',
          name: 'Входящее',
          icon: 'file-text',
          color: 'info',
        },
      ]),
    };
    const provider = new LetterChatReaderProvider(
      letters as never,
      undefined,
      undefined,
      undefined,
      undefined,
      catalog as never,
    );
    const refs = await provider.refs([LETTER]);
    expect(catalog.typeRefs).toHaveBeenCalledWith(['ltype-1']);
    expect(refs).toEqual([
      {
        id: LETTER,
        regNumber: 'Вх-2026/101',
        subject: 'О проекте',
        type: {
          id: 'ltype-1',
          code: 'incoming',
          category: 'letter',
          name: 'Входящее',
          icon: 'file-text',
          color: 'info',
        },
      },
    ]);
  });
});
