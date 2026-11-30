import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { LinkifiedText } from '../../../../shared/chat/message-text.js';
import { formatDateTime, withoutPatronymic } from '../../../../shared/lib/format.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { LetterAssignmentsList } from './letter-assignments-list.js';
import { LetterReadersList } from './letter-readers-list.js';

const t = ui.letters.resolutionBlock;

/**
 * «Резолюция» — ПЕРВЫЙ блок левой колонки входящего (#463, указание
 * владельца 07.12): у письма нет описания, его место занимает решение
 * руководителя. Как на бумаге: текст резолюции и под ним одной строкой —
 * кто наложил, когда и срок (если есть). Одна рамка без шапок и подвалов;
 * исполнитель письма — поле письма, не часть резолюции. Ниже — поручения
 * (или получатели ознакомления). Пока резолюции нет — блока нет.
 */
export function LetterResolutionBlock({ letter }: { letter: LetterDetail }) {
  if (letter.direction !== 'incoming' || letter.resolver === null) return null;
  const acquaint = letter.readers.length > 0;
  const meta = [
    withoutPatronymic(letter.resolver.displayName),
    letter.resolvedAt ? formatDateTime(letter.resolvedAt) : null,
  ].filter(Boolean);

  return (
    <section className="mb-6 flex flex-col gap-5 border-b border-border pb-6">
      <div className="flex flex-col gap-1.5">
        <NodeLabel label={t.title} />
        <div className="rounded-[14px] border border-border px-4 py-3">
          {letter.resolution ? (
            <div className="text-[15px] leading-relaxed whitespace-pre-wrap text-foreground">
              <LinkifiedText text={letter.resolution} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t.noText}</p>
          )}
          <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-label-sm text-muted-foreground">
            <span>{meta.join(' · ')}</span>
            {letter.responseDeadline ? (
              <>
                <span aria-hidden>·</span>
                <span>
                  {t.deadline}{' '}
                  <span className="font-mono text-foreground tabular-nums">
                    {formatIsoDate(letter.responseDeadline)}
                  </span>
                </span>
              </>
            ) : null}
          </p>
        </div>
      </div>
      {acquaint ? <LetterReadersList letter={letter} /> : <LetterAssignmentsList letter={letter} />}
    </section>
  );
}
