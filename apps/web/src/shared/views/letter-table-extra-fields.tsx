import type { LetterBox, LetterListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { formatIsoDate } from '../custom-fields/value-format.js';
import { localIsoDay } from '../lib/local-day.js';
import { monoCell, PersonCell } from '../ui/person-cell.js';
import type { DataTableField } from './data-table.js';
import {
  AssignmentsSummary,
  dash,
  formatSpentHours,
  LetterRepliesCell,
  LetterReplyToCell,
} from './letter-table-cells.js';

/**
 * Дополнительные системные колонки журналов писем (#464, #465):
 * - для входящих: «Поручения», «Часы», «Ответ», а также скрытые по умолчанию
 *   «Исполнитель письма» и «Расписавший»;
 * - для исходящих: «Автор», «Подписал», «Отправлено», «Способ отправки», «В ответ на»;
 * - для «Закрытых без регистрации»: «Причина закрытия».
 * Вынесены в отдельный модуль ради инварианта I5 (≤ 300 строк).
 */
export function makeLetterExtraFields({
  box,
  showClosedReason = false,
}: {
  box?: LetterBox;
  showClosedReason?: boolean;
}): DataTableField<LetterListItem>[] {
  const incoming = box === 'incoming';
  const outgoing = box === 'outgoing';
  const j = ui.letters.journals;
  return [
    {
      id: 'executor',
      label: j.executorColumn,
      defaultVisible: false,
      defaultWidth: 176,
      minWidth: 120,
      render: (letter) => <PersonCell user={letter.executor} />,
      sortValue: (letter) => letter.executor?.displayName ?? null,
    },
    {
      id: 'resolver',
      label: j.resolverColumn,
      defaultVisible: false,
      defaultWidth: 176,
      minWidth: 120,
      render: (letter) => <PersonCell user={letter.resolver} />,
      sortValue: (letter) => letter.resolver?.displayName ?? null,
    },
    {
      id: 'author',
      label: j.authorColumn,
      defaultVisible: outgoing,
      defaultWidth: 176,
      minWidth: 120,
      render: (letter) => <PersonCell user={letter.author ?? null} />,
      sortValue: (letter) => letter.author?.displayName ?? null,
    },
    {
      id: 'signedBy',
      label: j.signedByColumn,
      defaultVisible: outgoing,
      defaultWidth: 176,
      minWidth: 120,
      render: (letter) => <PersonCell user={letter.signedBy ?? null} />,
      sortValue: (letter) => letter.signedBy?.displayName ?? null,
    },
    {
      id: 'sentAt',
      label: j.sentAtColumn,
      defaultVisible: outgoing,
      defaultWidth: 132,
      minWidth: 104,
      render: (letter) =>
        letter.sentAt ? (
          <span className={monoCell}>
            {formatIsoDate(localIsoDay(letter.sentAt) ?? letter.sentAt.slice(0, 10))}
          </span>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.sentAt ?? null,
    },
    {
      id: 'sendMethod',
      label: j.sendMethodColumn,
      defaultVisible: outgoing,
      defaultWidth: 164,
      minWidth: 120,
      render: (letter) =>
        letter.sendMethod ? (
          <span className="truncate text-sm">{letter.sendMethod.name}</span>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.sendMethod?.name ?? null,
    },
    {
      id: 'assignmentsCount',
      label: j.assignmentsColumn,
      defaultVisible: incoming,
      defaultWidth: 112,
      minWidth: 88,
      render: (letter) => (
        <AssignmentsSummary
          closed={letter.assignmentsClosed ?? 0}
          total={letter.assignmentsTotal ?? 0}
        />
      ),
      sortValue: (letter) => letter.assignmentsTotal ?? 0,
    },
    {
      id: 'spentMinutes',
      label: j.spentHoursColumn,
      defaultVisible: incoming,
      defaultWidth: 96,
      minWidth: 80,
      render: (letter) => {
        const formatted = formatSpentHours(letter.spentMinutes ?? 0);
        return formatted ? <span className={monoCell}>{formatted}</span> : dash;
      },
      sortValue: (letter) => letter.spentMinutes ?? 0,
    },
    {
      id: 'replies',
      label: j.repliesColumn,
      defaultVisible: incoming,
      defaultWidth: 156,
      minWidth: 112,
      render: (letter) => <LetterRepliesCell replies={letter.replies ?? []} />,
      sortValue: (letter) => letter.replies?.length ?? 0,
    },
    {
      id: 'replyTo',
      label: ui.letters.outgoing.replyToLabel,
      defaultVisible: outgoing,
      defaultWidth: 148,
      minWidth: 108,
      render: (letter) => <LetterReplyToCell replyTo={letter.replyTo} />,
      sortValue: (letter) => letter.replyTo?.regNumber ?? null,
    },
    {
      id: 'closedReason',
      label: j.closedReasonColumn,
      defaultVisible: showClosedReason,
      defaultWidth: 240,
      minWidth: 140,
      maxWidth: 420,
      render: (letter) =>
        letter.closedReason ? (
          <span className="truncate text-sm text-muted-foreground" title={letter.closedReason}>
            {letter.closedReason}
          </span>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.closedReason ?? null,
    },
  ];
}
