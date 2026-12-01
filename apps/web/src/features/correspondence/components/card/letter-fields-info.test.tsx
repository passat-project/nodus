// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

import { infoFieldDefs } from './letter-fields-info.js';

afterEach(cleanup);

describe('infoFieldDefs для исходящего письма (#464)', () => {
  it('рендерит автора, подписавшего, способ/дату отправки, email-адреса и примечание', () => {
    const letter = {
      id: 'l-out',
      direction: 'outgoing',
      source: 'manual',
      regDate: '2026-12-01',
      receivedAt: '2026-12-01T08:00:00.000Z',
      registrar: { id: 'u-reg', displayName: 'Секретарь', avatarUrl: null },
      author: { id: 'u-author', displayName: 'Иван Автор', avatarUrl: null },
      signedBy: { id: 'u-dir', displayName: 'Пётр Директор', avatarUrl: null },
      signedAt: '2026-12-01T09:00:00.000Z',
      signMethod: 'paper',
      sentAt: '2026-12-01T10:00:00.000Z',
      sendMethod: { id: 'm-1', name: 'Электронная почта' },
      sentToEmails: { to: ['client@example.by'], cc: ['copy@example.by'] },
      sendNote: 'Отправлено с общего ящика',
      type: { id: 't-1', name: 'Исходящее письмо' },
      mail: null,
    } as unknown as LetterDetail;

    const defs = infoFieldDefs(letter, false);
    const keys = defs.map((d) => d.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'author',
        'signedBy',
        'sentInfo',
        'sentToEmails',
        'sendNote',
        'regDate',
        'registrar',
      ]),
    );

    render(
      <div>
        {defs.map((d) => (
          <div key={d.key}>{d.render()}</div>
        ))}
      </div>,
    );
    expect(screen.getByText('Иван Автор')).toBeTruthy();
    expect(screen.getByText('Пётр Директор')).toBeTruthy();
    expect(screen.getByText('client@example.by, copy@example.by')).toBeTruthy();
    expect(screen.getByText('Отправлено с общего ящика')).toBeTruthy();
  });
});
