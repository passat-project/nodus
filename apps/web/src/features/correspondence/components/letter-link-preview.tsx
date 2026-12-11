import { Mail } from 'lucide-react';
import { ui, type LetterDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import {
  EntityInlineLink,
  EntityInlineSkeleton,
  EntityInlineUnavailable,
} from '../../../shared/chat/entity-inline-link.js';
import {
  cachedEntityLabel,
  registerEntityHoverPreview,
  registerLinkPreview,
  type EntityHoverCardBodyProps,
  type LinkPreviewProps,
} from '../../../shared/chat/link-previews.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { ProcessTypeIdentityIcon } from '../../../shared/ui/process-type-identity-icon.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';
import { useLetterDetail } from '../api/letters-queries.js';
import { letterNumber, letterSubject } from '../lib/letter-format.js';

/** Карточка-сводка письма в `HoverCard` при наведении на инлайн-ссылку (#1412). */
export function LetterHoverPreview({ letter }: { letter: LetterDetail }) {
  const typeColor = letter.type?.color ?? 'neutral';
  const typeIcon = letter.type?.icon;

  return (
    <div className="space-y-2 text-left">
      <div className="flex items-center gap-2">
        <ProcessTypeIdentityIcon
          color={typeColor}
          icon={typeIcon}
          fallback="letter"
          className="size-6 rounded-md"
          iconClassName="size-[0.7rem]"
        />
        <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
          {letter.type?.name ?? ui.chat.projectSpace.feedKindLetter}
        </span>
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
          {letterNumber(letter)}
        </span>
      </div>

      <p
        className={cn(
          'line-clamp-2 text-sm leading-snug font-medium',
          letter.subject ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {letterSubject(letter)}
      </p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 text-foreground/90">
          <span
            className={cn('size-1.5 shrink-0 rounded-full', stageTone[letter.stage.color].dot)}
            aria-hidden
          />
          <span>{letter.stage.name}</span>
        </span>
        {letter.counterparty?.name ? (
          <>
            <span className="text-border" aria-hidden>
              ·
            </span>
            <span>{letter.counterparty.name}</span>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Инлайн-ссылка на письмо в мессенджере и Ленте проекта (#55, #1412):
 * ссылка `portal://letter/<id>` или deep-link стека разворачивается прямо в тексте
 * в значок типа письма и кликабельную тему; при наведении — сводка с номером,
 * контрагентом и статусом. Нет доступа/письма — нейтральная заглушка без темы.
 */
export function LetterLinkPreview({ id, passive }: LinkPreviewProps) {
  const { data: letter, isLoading, isError } = useLetterDetail(id);
  const openCard = useOpenCard();

  if (isLoading) {
    const instant = cachedEntityLabel('letter', id);
    if (instant) {
      return (
        <EntityInlineLink
          href={`?cards=letter:${id}`}
          icon={<Mail className="size-[0.8rem]" strokeWidth={1.75} />}
          title={instant}
          onClick={() => openCard({ kind: 'letter', id })}
          passive={passive}
        />
      );
    }
    return <EntityInlineSkeleton />;
  }
  if (isError || !letter) {
    return (
      <EntityInlineUnavailable
        icon={<Mail className="size-[0.8rem]" strokeWidth={1.75} />}
        label={ui.letters.card.notFound}
      />
    );
  }

  const icon = letter.type?.icon ? (
    <ProcessTypeGlyph icon={letter.type.icon} className="size-[0.8rem]" />
  ) : (
    <Mail className="size-[0.8rem]" strokeWidth={1.75} />
  );
  const iconToneClass = letter.type?.color ? stageTone[letter.type.color].glyph : undefined;

  return (
    <EntityInlineLink
      href={`?cards=letter:${letter.id}`}
      icon={icon}
      iconToneClass={iconToneClass}
      title={letterSubject(letter)}
      onClick={() => openCard({ kind: 'letter', id: letter.id })}
      preview={<LetterHoverPreview letter={letter} />}
      passive={passive}
    />
  );
}

/** Содержимое `HoverCard` письма по `id` для живого чипа в композере (#1395). */
function LetterHoverCardById({ id }: EntityHoverCardBodyProps) {
  const { data: letter, isLoading } = useLetterDetail(id);
  if (isLoading) return <EntityInlineSkeleton />;
  if (!letter) return <p className="text-xs text-muted-foreground">{ui.letters.card.notFound}</p>;
  return <LetterHoverPreview letter={letter} />;
}

registerLinkPreview('letter', LetterLinkPreview);
registerEntityHoverPreview('letter', LetterHoverCardById);
