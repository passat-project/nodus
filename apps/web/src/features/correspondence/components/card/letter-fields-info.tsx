import {
  AtSign,
  CalendarCheck,
  FileSignature,
  Lock,
  Mail,
  ScanLine,
  Send,
  Shapes,
  StickyNote,
  UserPen,
} from 'lucide-react';
import type { LetterDetail, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';

import { formatDateTimeShort } from '../../../../shared/lib/format.js';
import type { EntityFieldDef } from '../../../../shared/ui/entity-fields.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { mono, notSet } from './letter-value-bits.js';

function Person({ user }: { user: UserRef | null | undefined }) {
  if (!user) return notSet;
  return (
    <>
      <PersonAvatar name={user.displayName} avatarUrl={user.avatarUrl} className="size-6" />
      <span className="truncate">{user.displayName}</span>
      <UserDeactivatedBadge user={user} />
    </>
  );
}

/**
 * Читательские строки доски реквизитов письма (пара к `letter-fields-board`):
 * - у входящего: дата регистрации, регистратор, поступление, отправитель почты, тип;
 * - у исходящего (#464): автор, кто/когда/как подписал, дата/способ/адресаты
 *   отправки, дата регистрации и регистратор, тип.
 */
export function infoFieldDefs(letter: LetterDetail, unregistered: boolean): EntityFieldDef[] {
  const isOutgoing = letter.direction === 'outgoing';
  const out = ui.letters.outgoing;
  const emailList = letter.sentToEmails
    ? [...letter.sentToEmails.to, ...(letter.sentToEmails.cc ?? [])]
    : [];

  return [
    ...(isOutgoing && letter.author
      ? [
          {
            key: 'author',
            icon: <UserPen className="size-3.5" />,
            label: out.authorLabel,
            render: () => <Person user={letter.author} />,
          },
        ]
      : []),
    ...(isOutgoing && letter.signedBy
      ? [
          {
            key: 'signedBy',
            icon: <FileSignature className="size-3.5" />,
            label: out.signedByLabel,
            render: () => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <Person user={letter.signedBy} />
                </span>
                <span className="truncate text-label-sm text-muted-foreground">
                  {[
                    letter.signMethod === 'paper'
                      ? out.signedOnPaper
                      : letter.signMethod === 'esign'
                        ? out.signedByEsign
                        : null,
                    letter.signedAt ? formatDateTimeShort(letter.signedAt) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            ),
          },
        ]
      : []),
    ...(isOutgoing && (letter.sentAt || letter.sendMethod)
      ? [
          {
            key: 'sentInfo',
            icon: <Send className="size-3.5" />,
            label: out.sentAtLabel,
            render: () => (
              <span className="flex min-w-0 flex-col gap-0.5">
                {letter.sentAt ? mono(formatDateTimeShort(letter.sentAt)) : notSet}
                {letter.sendMethod ? (
                  <span className="truncate text-label-sm text-muted-foreground">
                    {letter.sendMethod.name}
                  </span>
                ) : null}
              </span>
            ),
          },
        ]
      : []),
    ...(isOutgoing && emailList.length > 0
      ? [
          {
            key: 'sentToEmails',
            icon: <AtSign className="size-3.5" />,
            label: out.sendMailTo,
            render: () => (
              <span className="truncate font-mono text-label-sm text-muted-foreground">
                {emailList.join(', ')}
              </span>
            ),
          },
        ]
      : []),
    ...(isOutgoing && letter.sendNote
      ? [
          {
            key: 'sendNote',
            icon: <StickyNote className="size-3.5" />,
            label: out.sendNoteLabel,
            render: () => <span className="break-words text-sm">{letter.sendNote}</span>,
          },
        ]
      : []),
    ...(unregistered
      ? []
      : [
          {
            key: 'regDate',
            icon: <CalendarCheck className="size-3.5" />,
            label: ui.letters.fields.regDate,
            render: () => (letter.regDate ? mono(formatIsoDate(letter.regDate)) : notSet),
          },
          {
            key: 'registrar',
            icon: <UserPen className="size-3.5" />,
            label: ui.letters.fields.registrar,
            render: () => <Person user={letter.registrar} />,
          },
        ]),
    ...(!isOutgoing
      ? [
          {
            key: 'received',
            icon:
              letter.source === 'manual' ? (
                <ScanLine className="size-3.5" />
              ) : (
                <Mail className="size-3.5" />
              ),
            label: ui.letters.fields.receivedAt,
            render: () => mono(formatDateTimeShort(letter.receivedAt)),
          },
        ]
      : []),
    ...(!isOutgoing && letter.mail
      ? [
          {
            key: 'sender',
            icon: <AtSign className="size-3.5" />,
            label: ui.letters.fields.sender,
            render: () => (
              <span className="flex min-w-0 flex-col">
                <span className="truncate">
                  {letter.mail!.fromName ?? letter.mail!.fromAddress}
                </span>
                <span className="truncate font-mono text-label-sm text-muted-foreground">
                  {letter.mail!.fromAddress}
                </span>
              </span>
            ),
          },
        ]
      : []),
    {
      key: 'type',
      icon: <Shapes className="size-3.5" />,
      label: ui.letters.fields.type,
      render: () => <span className="truncate">{letter.type.name}</span>,
    },
  ];
}

/** Поле «Конфиденциально» для карточки письма с автоблокировкой в закрытом проекте (#2038). */
export function confidentialFieldDef(params: {
  letter: LetterDetail;
  editable: boolean;
  isSecretProject: boolean;
  onChange: (confidential: boolean) => void;
}): EntityFieldDef {
  const { letter, editable, isSecretProject, onChange } = params;
  const checked = isSecretProject || letter.confidential;
  const hint = isSecretProject
    ? ui.letters.confidential.secretProjectConfidentialHint
    : ui.letters.confidential.hint;
  return {
    key: 'confidential',
    icon: <Lock className="size-3.5" />,
    label: ui.letters.confidential.label,
    render: () => (
      <div className="flex min-h-8 min-w-0 items-center gap-2.5">
        <Switch
          checked={checked}
          disabled={!editable || isSecretProject}
          aria-label={ui.letters.confidential.label}
          onCheckedChange={onChange}
        />
        {checked ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </div>
    ),
  };
}
