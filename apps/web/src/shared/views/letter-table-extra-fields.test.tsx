// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

import {
  AssignmentsSummary,
  formatSpentHours,
  LetterRepliesCell,
  LetterReplyToCell,
  RequiresActionDot,
  UnreadChatDot,
} from './letter-table-cells.js';
import { makeLetterExtraFields } from './letter-table-extra-fields.js';
import { makeLetterTableFields } from './letter-table-system-fields.js';

afterEach(cleanup);

const baseLetter: LetterListItem = {
  id: '10000000-0000-4000-8000-000000000001',
  typeId: '20000000-0000-4000-8000-000000000001',
  direction: 'incoming',
  stage: {
    id: '30000000-0000-4000-8000-000000000001',
    name: 'В работе',
    order: 2,
    systemState: 'active',
    color: 'info',
    outcome: null,
  },
  regNumber: 'Вх-1/2026',
  regDate: '2026-12-01',
  registeredAt: '2026-12-01T09:00:00.000Z',
  receivedAt: '2026-12-01T08:00:00.000Z',
  source: 'manual',
  mailFromName: null,
  mailFromAddress: null,
  subject: 'Согласование разделов',
  counterparty: { id: '40000000-0000-4000-8000-000000000001', name: 'ОАО «Заказчик»' },
  theirNumber: '12-01',
  theirDate: '2026-11-30',
  receiptMethod: null,
  project: null,
  addressee: {
    id: '50000000-0000-4000-8000-000000000001',
    displayName: 'Директор',
    avatarUrl: null,
  },
  executor: { id: '50000000-0000-4000-8000-000000000002', displayName: 'ГИП', avatarUrl: null },
  resolver: {
    id: '50000000-0000-4000-8000-000000000001',
    displayName: 'Директор',
    avatarUrl: null,
  },
  author: { id: '50000000-0000-4000-8000-000000000003', displayName: 'Инженер', avatarUrl: null },
  signedBy: {
    id: '50000000-0000-4000-8000-000000000001',
    displayName: 'Директор',
    avatarUrl: null,
  },
  signedAt: '2026-12-01T10:00:00.000Z',
  signMethod: 'paper',
  sentAt: '2026-12-01T11:00:00.000Z',
  sendMethod: { id: '60000000-0000-4000-8000-000000000001', name: 'Эл. почта' },
  replies: [
    {
      id: '70000000-0000-4000-8000-000000000001',
      regNumber: 'Исх-10/2026',
      subject: 'Ответ',
    },
  ],
  requiresMyAction: true,
  hasUnreadChat: true,
  assignmentsTotal: 3,
  assignmentsClosed: 2,
  spentMinutes: 150,
  closedReason: 'Дубликат обращения',
  responseDeadline: '2026-12-10',
  replyTo: {
    id: '80000000-0000-4000-8000-000000000001',
    regNumber: 'Вх-99/2026',
    subject: 'Запрос',
  },
  attachmentCount: 1,
  viewed: true,
  confidential: false,
};

describe('letter-table-cells и letter-table-extra-fields (#465)', () => {
  it('formatSpentHours форматирует 0, минуты и точные часы с минутами (#2070)', () => {
    expect(formatSpentHours(0)).toBe('');
    expect(formatSpentHours(45)).toBe('45 м');
    expect(formatSpentHours(150)).toBe('2 ч 30 м');
    expect(formatSpentHours(138)).toBe('2 ч 18 м');
    expect(formatSpentHours(120)).toBe('2 ч');
  });

  it('ячейки действий, чата, поручений и связей рендерят читаемый текст', () => {
    render(
      <div>
        <RequiresActionDot />
        <UnreadChatDot />
        <AssignmentsSummary closed={2} total={3} />
        <LetterRepliesCell replies={baseLetter.replies ?? []} />
        <LetterReplyToCell replyTo={baseLetter.replyTo} />
      </div>,
    );
    expect(screen.getByTestId('letter-action-dot')).toBeTruthy();
    expect(screen.getByTestId('letter-unread-chat')).toBeTruthy();
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(screen.getByText('Исх-10/2026')).toBeTruthy();
    expect(screen.getByText('Вх-99/2026')).toBeTruthy();
  });

  it('makeLetterExtraFields задаёт правильные умолчания видимости для incoming, outgoing и closedReason', () => {
    const incoming = makeLetterExtraFields({ box: 'incoming' });
    expect(incoming.find((f) => f.id === 'assignmentsCount')?.defaultVisible).toBe(true);
    expect(incoming.find((f) => f.id === 'spentMinutes')?.defaultVisible).toBe(true);
    expect(incoming.find((f) => f.id === 'replies')?.defaultVisible).toBe(true);
    expect(incoming.find((f) => f.id === 'author')?.defaultVisible).toBe(false);

    const outgoing = makeLetterExtraFields({ box: 'outgoing' });
    expect(outgoing.find((f) => f.id === 'author')?.defaultVisible).toBe(true);
    expect(outgoing.find((f) => f.id === 'signedBy')?.defaultVisible).toBe(true);
    expect(outgoing.find((f) => f.id === 'sentAt')?.defaultVisible).toBe(true);
    expect(outgoing.find((f) => f.id === 'sendMethod')?.defaultVisible).toBe(true);
    expect(outgoing.find((f) => f.id === 'replyTo')?.defaultVisible).toBe(true);
    expect(outgoing.find((f) => f.id === 'assignmentsCount')?.defaultVisible).toBe(false);

    const closed = makeLetterExtraFields({ box: 'new', showClosedReason: true });
    expect(closed.find((f) => f.id === 'closedReason')?.defaultVisible).toBe(true);
    // Проверяем рендер и sortValue всех 11 дополнительных колонок (с данными и пустых).
    const emptyLetter = {
      ...baseLetter,
      executor: null,
      resolver: null,
      author: null,
      signedBy: null,
      sentAt: null,
      sendMethod: null,
      assignmentsTotal: 0,
      assignmentsClosed: 0,
      spentMinutes: 0,
      replies: [],
      replyTo: null,
      closedReason: null,
    };
    for (const field of closed) {
      expect(render(<span>{field.render(baseLetter)}</span>).container.textContent).not.toBe('');
      cleanup();
      expect(render(<span>{field.render(emptyLetter)}</span>).container.textContent).not.toBe('');
      cleanup();
      field.sortValue?.(baseLetter);
      field.sortValue?.(emptyLetter);
    }
  });

  it('sentAt показывает локальный день, а не UTC-срез (#1330)', () => {
    const sentAt = makeLetterExtraFields({ box: 'outgoing' }).find((f) => f.id === 'sentAt')!;
    // 00:30 местного 25.09 — в UTC ещё 24.09: slice(0, 10) показывал 24.09.
    const letter = { ...baseLetter, sentAt: new Date(2026, 8, 25, 0, 30).toISOString() };
    render(<span>{sentAt.render(letter)}</span>);
    expect(screen.getByText('25.09.2026')).toBeTruthy();
  });

  it('колонка subject в журнале показывает точку «Требует моего действия» и индикатор «Новое в чате»', () => {
    const subjectField = makeLetterTableFields({ box: 'incoming' }).find(
      (f) => f.id === 'subject',
    )!;
    render(<span>{subjectField.render(baseLetter)}</span>);
    expect(screen.getByTestId('letter-action-dot')).toBeTruthy();
    expect(screen.getByTestId('letter-unread-chat')).toBeTruthy();
  });
});
