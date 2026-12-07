// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui, type LetterDetail } from '@nodus/contracts';

import { LetterFieldAlerts, LetterReadOnlyHint } from './letter-fields-alerts.js';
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

  it('LetterFieldAlerts и LetterReadOnlyHint рендерят ошибки отправки, флаги почты и подсказку чтения', () => {
    const letter = {
      id: 'l-err',
      registeredAt: '2026-12-01T08:00:00.000Z',
      stage: { systemState: 'active' },
      sendError: 'SMTP 550 mailbox unavailable',
      mail: {
        parseIssue: true,
        storageIncomplete: true,
        bodyPdfIssue: true,
      },
    } as unknown as LetterDetail;

    render(
      <div>
        <LetterFieldAlerts letter={letter} />
        <LetterReadOnlyHint letter={letter} editable={false} />
      </div>,
    );
    expect(screen.getByText('SMTP 550 mailbox unavailable')).toBeTruthy();
    expect(screen.getByText(ui.letters.card.mailParseIssue)).toBeTruthy();
    expect(screen.getByText(ui.letters.card.mailStorageIncomplete)).toBeTruthy();
    expect(screen.getByText(ui.letters.card.mailBodyPdfIssue)).toBeTruthy();
    expect(screen.getByText(ui.letters.card.readOnlyHint)).toBeTruthy();
  });
});
