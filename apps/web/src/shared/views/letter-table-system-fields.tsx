import { Lock, Paperclip } from 'lucide-react';
import type {
  CustomFieldDefinition,
  LetterBox,
  LetterListItem,
  ProcessTypeIcon,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { cn } from '@nodus/ui/lib/utils';

import { projectsAvailable } from '../api/projects-available.js';
import { formatIsoDate } from '../custom-fields/value-format.js';
import { formatDateTimeShort } from '../lib/format.js';
import { monoCell, PersonCell } from '../ui/person-cell.js';
import { ProjectIdentityIcon } from '../ui/project-identity-icon.js';
import { StageChip } from '../ui/stage-chip.js';
import { ProcessTypeGlyph } from '../workflow/process-type-icon.js';
import { attributeColumnFields } from './attribute-fields.js';
import type { DataTableField } from './data-table.js';

import {
  dash,
  RequiresActionDot,
  ResponseDeadline,
  theirReference,
  UnreadChatDot,
} from './letter-table-cells.js';
import { makeLetterExtraFields } from './letter-table-extra-fields.js';

/** Значок типа письма для строки журнала (#463): тип выбирает канцелярия,
 *  и по значку видно, какой это маршрут (обычное / информационное). */
export interface LetterTypeGlyph {
  icon: string;
  name: string;
}

export function makeLetterTableFields({
  counterpartyVisible = true,
  box,
  definitions,
  typeGlyphs,
  showClosedReason = false,
}: {
  counterpartyVisible?: boolean;
  box?: LetterBox;
  definitions?: readonly CustomFieldDefinition[];
  typeGlyphs?: ReadonlyMap<string, LetterTypeGlyph>;
  /** Показывать колонку «Причина закрытия» по умолчанию (для «Закрытых без регистрации», #465). */
  showClosedReason?: boolean;
} = {}): DataTableField<LetterListItem>[] {
  const fresh = box === 'new';
  const outgoing = box === 'outgoing';
  const fields: DataTableField<LetterListItem>[] = [
    {
      id: 'regNumber',
      label: ui.letters.fields.regNumber,
      defaultVisible: !fresh,
      defaultWidth: 108,
      minWidth: 92,
      maxWidth: 200,
      render: (letter) => (
        <span className="truncate font-mono text-label-sm text-foreground tabular-nums">
          {letter.regNumber ?? ui.letters.noNumber}
        </span>
      ),
      sortValue: (letter) => letter.registeredAt,
    },
    {
      id: 'regDate',
      label: ui.letters.fields.regDate,
      defaultVisible: !fresh,
      defaultWidth: 106,
      minWidth: 96,
      render: (letter) =>
        letter.regDate ? <span className={monoCell}>{formatIsoDate(letter.regDate)}</span> : dash,
      sortValue: (letter) => letter.registeredAt,
    },
    {
      id: 'sender',
      label: ui.letters.fields.sender,
      defaultVisible: fresh,
      defaultWidth: 240,
      minWidth: 140,
      maxWidth: 420,
      render: (letter) => {
        if (letter.source !== 'mail' || !letter.mailFromAddress) {
          return (
            <span className="truncate text-sm text-muted-foreground">
              {ui.letters.pipeline.senderManual}
            </span>
          );
        }
        const label = letter.mailFromName
          ? `${letter.mailFromName} <${letter.mailFromAddress}>`
          : letter.mailFromAddress;
        return (
          <span className="truncate text-sm" title={label}>
            {letter.mailFromName ?? letter.mailFromAddress}
          </span>
        );
      },
      sortValue: (letter) => letter.mailFromName ?? letter.mailFromAddress ?? null,
    },
    {
      id: 'counterparty',
      label: ui.letters.fields.counterparty,
      // Очередь «Новые»: корреспондент и адресат до регистрации почти всегда
      // пустые — дефолт очереди несёт отправителя, тему, время и файлы, а эти
      // две колонки канцелярия берёт шестерёнкой (иначе полезные уезжают за
      // горизонтальный скролл).
      defaultVisible: counterpartyVisible && !fresh,
      defaultWidth: 170,
      minWidth: 128,
      maxWidth: 420,
      render: (letter) =>
        letter.counterparty ? (
          <span className="truncate text-sm" title={letter.counterparty.name}>
            {letter.counterparty.name}
          </span>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.counterparty?.name ?? null,
    },
    {
      id: 'subject',
      label: ui.letters.fields.subject,
      defaultVisible: true,
      defaultWidth: 270,
      minWidth: 160,
      maxWidth: 640,
      locked: true,
      render: (letter) => {
        // «Я ещё не открывал» (редизайн #56): личная метка очереди «Новые»,
        // журналы её не показывают. Грамматика непрочитанного мессенджера —
        // счётчик NodeChip danger; здесь счётчика нет (письмо одно), поэтому
        // бинарная метка: точка info-семантики (тон чат-действий, не чертёжный
        // port и не кричащий danger на всей очереди) + полужирная тема по
        // почтовому паттерну: необработанная строка читается весом, открытая
        // стихает до обычного medium.
        const unread = fresh && !letter.viewed;
        const needsAction = !fresh && Boolean(letter.requiresMyAction);
        const glyph = typeGlyphs?.get(letter.typeId) ?? null;
        return (
          <span className="flex min-w-0 items-center text-sm" title={letter.subject ?? undefined}>
            {/* Фиксированный слот индикатора (точка непрочитанного / «требует действия»):
                все значки типов и темы стоят строго на одной вертикали, без сдвига. */}
            <span
              aria-hidden={!needsAction && !unread}
              className="mr-1.5 flex w-2.5 shrink-0 items-center justify-center"
            >
              {needsAction ? (
                <RequiresActionDot className="mr-0" />
              ) : unread ? (
                <span
                  title={ui.letters.list.unreadDot}
                  className="inline-block size-2 rounded-full bg-info"
                />
              ) : null}
            </span>
            {/* Тип письма — значком перед темой, как тип задачи в её списке. */}
            {glyph ? (
              <ProcessTypeGlyph
                icon={glyph.icon as ProcessTypeIcon}
                className="mr-1.5 size-3.5 shrink-0 text-muted-foreground"
                label={glyph.name}
              />
            ) : null}
            {/* «Конфиденциально» (#461): бейдж-замок только видящим письмо —
                остальным строки нет вовсе (списки фильтрует сервер). */}
            {letter.confidential ? (
              <Lock
                aria-label={ui.letters.confidential.badge}
                className="mr-1.5 size-3 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
              />
            ) : null}
            <span
              className={cn(
                'min-w-0 truncate',
                letter.subject
                  ? unread || needsAction
                    ? 'font-semibold'
                    : 'font-medium'
                  : 'text-muted-foreground',
              )}
            >
              {letter.subject ?? ui.letters.noSubject}
            </span>
            {letter.hasUnreadChat ? <UnreadChatDot /> : null}
          </span>
        );
      },
      sortValue: (letter) => letter.subject,
    },
    {
      id: 'stage',
      label: ui.letters.fields.stage,
      defaultVisible: !fresh,
      defaultWidth: 148,
      minWidth: 112,
      render: (letter) => <StageChip name={letter.stage.name} color={letter.stage.color} />,
      // order стадии — по ходу маршрута, а не по алфавиту.
      sortValue: (letter) => letter.stage.order,
    },
    {
      id: 'responseDeadline',
      label: ui.letters.fields.responseDeadline,
      defaultVisible: !fresh && !outgoing,
      defaultWidth: 116,
      minWidth: 100,
      render: (letter) => (
        <ResponseDeadline deadline={letter.responseDeadline} state={letter.stage.systemState} />
      ),
      sortValue: (letter) => letter.responseDeadline,
    },
    {
      id: 'addressee',
      label: ui.letters.fields.addressee,
      defaultVisible: !fresh && !outgoing,
      defaultWidth: 168,
      minWidth: 120,
      render: (letter) => <PersonCell user={letter.addressee} />,
      sortValue: (letter) => letter.addressee?.displayName ?? null,
    },
    {
      id: 'theirNumber',
      label: ui.letters.fields.theirNumberAndDate,
      defaultVisible: !fresh && !outgoing,
      defaultWidth: 172,
      minWidth: 120,
      maxWidth: 300,
      render: (letter) => {
        const reference = theirReference(letter);
        return reference ? (
          <span className={cn(monoCell, 'truncate')} title={reference}>
            {reference}
          </span>
        ) : (
          dash
        );
      },
      sortValue: (letter) => letter.theirDate,
    },
    {
      id: 'receiptMethod',
      label: ui.letters.fields.receiptMethod,
      defaultVisible: false,
      defaultWidth: 168,
      minWidth: 120,
      render: (letter) =>
        letter.receiptMethod ? (
          <span className="truncate text-sm">{letter.receiptMethod.name}</span>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.receiptMethod?.name ?? null,
    },
    {
      id: 'receivedAt',
      label: ui.letters.fields.receivedAt,
      defaultVisible: fresh,
      defaultWidth: 156,
      minWidth: 128,
      render: (letter) => (
        <span className={monoCell}>{formatDateTimeShort(letter.receivedAt)}</span>
      ),
      sortValue: (letter) => letter.receivedAt,
    },
    {
      id: 'files',
      label: ui.letters.fields.files,
      defaultVisible: fresh,
      defaultWidth: 88,
      minWidth: 72,
      render: (letter) =>
        letter.attachmentCount > 0 ? (
          <>
            <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className={monoCell}>{letter.attachmentCount}</span>
          </>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.attachmentCount,
    },
  ];
  if (projectsAvailable('letters')) {
    fields.splice(fields.length - 3, 0, {
      id: 'project',
      label: ui.letters.fields.project,
      defaultVisible: false,
      defaultWidth: 220,
      minWidth: 140,
      maxWidth: 420,
      render: (letter) =>
        letter.project ? (
          <>
            <ProjectIdentityIcon color={letter.project.color} className="size-5" />
            <span className="truncate text-sm">
              {letter.project.code ? (
                <span className={cn(monoCell, 'mr-1.5')}>{letter.project.code}</span>
              ) : null}
              {letter.project.name}
            </span>
          </>
        ) : (
          dash
        ),
      sortValue: (letter) => letter.project?.code ?? null,
    });
  }
  // Дополнительные системные колонки журналов (#464, #465) и атрибуты (#632).
  return [
    ...fields,
    ...makeLetterExtraFields({ box, showClosedReason }),
    ...attributeColumnFields<LetterListItem>({ definitions, module: 'letter' }),
  ];
}
