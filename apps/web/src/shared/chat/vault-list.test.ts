import { describe, expect, it } from 'vitest';
import type { FavoriteCard } from '@nodus/contracts';

import { extractCardUrls, favoriteVaultItems } from './vault-list.js';

function makeCard(text: string): FavoriteCard {
  return {
    id: '00000000-0000-4000-8000-0000000000f1',
    messageId: '00000000-0000-4000-8000-0000000000m1',
    conversationId: '00000000-0000-4000-8000-0000000000c1',
    conversationTitle: 'Тест',
    conversationType: 'group',
    threadRootId: null,
    author: {
      id: '00000000-0000-4000-8000-0000000000a1',
      firstName: 'Иван',
      lastName: 'Иванов',
      middleName: null,
      avatarUrl: null,
    },
    text,
    textFormat: 'markdown',
    attachments: [],
    createdAt: '2026-12-17T11:00:00.000Z',
    favoritedAt: '2026-12-17T11:05:00.000Z',
    deletedAt: null,
    obliterated: false,
  };
}

describe('extractCardUrls & favoriteVaultItems (#1643)', () => {
  it('извлекает чистый URL из Markdown-автолинков [url](url) и не склеивает их', () => {
    const gdoc =
      'https://docs.google.com/document/d/1XNphnPQXgXZcAOSA20rHG_ELiCWieZrDz4b9EZmRB-4/edit?usp=sharing';
    const text =
      `[https://docs.google.com/document/d/1XNphnPQXgXZcAOSA20rHG\\_ELiCWieZrDz4b9EZmRB-4/edit?usp=sharing](${gdoc}) ` +
      'и [https://github.com/passat-project/nodus/issues/1576](https://github.com/passat-project/nodus/issues/1576)';
    expect(extractCardUrls(text)).toEqual([
      gdoc,
      'https://github.com/passat-project/nodus/issues/1576',
    ]);
  });

  it('игнорирует ссылки в блоках кода и упоминаниях в витрине Избранного', () => {
    const text =
      '@[https://spoof.example.com](user:00000000-0000-4000-8000-000000000001) ' +
      '`https://code.example.com` ' +
      '[Документ](https://ok.example.com/doc)';
    const items = favoriteVaultItems([makeCard(text)], 'link');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'link', url: 'https://ok.example.com/doc' });
  });
});
