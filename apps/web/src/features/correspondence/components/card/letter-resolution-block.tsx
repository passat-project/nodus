import type { LetterDetail, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { LinkifiedText } from '../../../../shared/chat/message-text.js';
import { formatDateTime, withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { LetterAssignmentsList } from './letter-assignments-list.js';
import { LetterReadersList } from './letter-readers-list.js';

const t = ui.letters.resolutionBlock;

/**
 * «Резолюция и поручения» — ПЕРВЫЙ блок левой колонки входящего (#463,
 * указание владельца 07.12): у письма нет описания, его место занимает
 * решение руководителя — что сделать, кому и к какому сроку. Сколько бы
 * полей ни было у письма, резолюция и ход поручений видны без прокрутки.
 *
 * До резолюции — одна строка «Ждёт резолюции: …» (держатели, та же
 * проекция, что у «требует моего действия»). Незарегистрированное письмо
 * блока не показывает: решать по нему ещё нечего.
 */
export function LetterResolutionBlock({ letter }: { letter: LetterDetail }) {
  if (letter.direction !== 'incoming' || letter.registeredAt === null) return null;
  const resolved = letter.resolver !== null;
  const acquaint = letter.readers.length > 0;

  if (!resolved) {
    return letter.awaiting.length > 0 ? (
      <section className="mb-6">
        <NodeLabel label={t.title} />
        <WaitingLine label={t.waitingResolution} people={letter.awaiting} />
      </section>
    ) : null;
  }

  return (
    <section className="mb-6 border-b border-border pb-5">
      <div className="flex h-7 items-center gap-3">
        <NodeLabel label={t.title} />
        {letter.responseDeadline ? (
          <span className="ml-auto font-mono text-label-sm text-muted-foreground tabular-nums">
            {t.deadline} {formatIsoDate(letter.responseDeadline)}
          </span>
        ) : null}
      </div>
      {letter.resolution ? (
        <div className="mt-1 text-[15px] leading-relaxed whitespace-pre-wrap text-foreground">
          <LinkifiedText text={letter.resolution} />
        </div>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{t.noText}</p>
      )}
      <Signature person={letter.resolver} at={letter.resolvedAt} />
      {letter.awaiting.length > 0 ? (
        <WaitingLine label={t.waiting} people={letter.awaiting} />
      ) : null}
      {acquaint ? (
        <LetterReadersList letter={letter} />
      ) : (
        <LetterAssignmentsList letterId={letter.id} />
      )}
    </section>
  );
}

/** Подпись резолюции — кто и когда расписал, как на бумажной резолюции:
 *  справа под текстом, мелко. Исполнитель письма и наблюдатели — поля
 *  письма, не часть резолюции (вердикт владельца 07.12). */
function Signature({ person, at }: { person: UserRef | null; at: string | null }) {
  if (!person) return null;
  return (
    <div className="mt-2 flex items-center justify-end gap-1.5 text-label-sm text-muted-foreground">
      <PersonAvatar name={person.displayName} avatarUrl={person.avatarUrl} className="size-4" />
      <span>{withoutPatronymic(person.displayName)}</span>
      {at ? (
        <>
          <span aria-hidden>·</span>
          <span className="tabular-nums">{formatDateTime(at)}</span>
        </>
      ) : null}
    </div>
  );
}

/** «Ждёт: …» — от кого сейчас ждут кнопку (держатели письма). */
function WaitingLine({ label, people }: { label: string; people: readonly UserRef[] }) {
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted/50 px-2.5 py-1.5 text-sm">
      <span className="size-1.5 shrink-0 rounded-full bg-port" aria-hidden />
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate">
        {people.map((person) => withoutPatronymic(person.displayName)).join(', ')}
      </span>
    </div>
  );
}
