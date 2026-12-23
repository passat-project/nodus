import type { ReactNode } from 'react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { cn } from '@nodus/ui/lib/utils';

/** Единый стиль деликатного подчёркивания текста инлайн-ссылки (без подчёркивания иконки). */
const LABEL_UNDERLINE =
  'underline decoration-current/35 decoration-1 underline-offset-[3px] transition-colors group-hover/entity-link:decoration-current';

/**
 * Разбивает заголовок на первое слово и остаток, чтобы иконка типа сущности
 * оставалась визуально приклеена к началу названия и не повисала сиротой на конце строки.
 */
function splitLeadingWord(text: string): { head: string; tail: string; keepHead: boolean } {
  const spaceIdx = text.indexOf(' ');
  const head = spaceIdx === -1 ? text : text.slice(0, spaceIdx);
  const tail = spaceIdx === -1 ? '' : text.slice(spaceIdx);
  // Очень длинное слово без пробелов не держим в nowrap, чтобы не ломать ширину пузыря.
  return { head, tail, keepHead: head.length <= 28 };
}

/**
 * Единая инлайн-ссылка на сущность портала (задача, письмо и т.д.) для всех
 * поверхностей мессенджера — Ленты проекта, каналов, чатов и обсуждений (#1412):
 * - использует настоящий `<a>` (`display: inline`), поэтому течёт в одном потоке
 *   с окружающим текстом и естественно переносится на 2+ строки без разрыва строки
 *   до/после ссылки (в т.ч. внутри `line-clamp-2`);
 * - без фоновой заливки и рамок («матрёшки»), органично вписывается в любой пузырь;
 * - на своём цветном пузыре (`variant="default"`) переключается на цвет текста
 *   пузыря (канон Telegram, как у `UrlLink`);
 * - при наведении показывает компактную карточку метаданных (`HoverCard`);
 * - в режиме `passive` (сниппеты списков) рендерит простой `<span>` без вложенной ссылки.
 */
export function EntityInlineLink({
  href,
  icon,
  iconToneClass,
  title,
  onClick,
  preview,
  passive = false,
}: {
  /** Внутренний deep-link (`?cards=task:<id>`) для семантики `<a>` и копирования адреса. */
  href: string;
  /** Значок типа сущности (декоративный, без `<title>`, чтобы не засорять `textContent`). */
  icon: ReactNode;
  /** Класс цвета значка (например `stageTone[color].glyph`); на своём пузыре перекрывается. */
  iconToneClass?: string;
  /** Человекочитаемое название сущности (заголовок задачи, тема письма). */
  title: string;
  /** Открытие карточки сущности в стеке приложения. */
  onClick: () => void;
  /** Содержимое ховер-карточки с метаданными сущности (номер, статус, исполнитель, срок). */
  preview?: ReactNode;
  /** Пассивный режим для сниппетов внутри кликабельной строки (без `<a>` и `HoverCard`). */
  passive?: boolean;
}) {
  const { head, tail, keepHead } = splitLeadingWord(title);
  const iconWrapClass = cn(
    'mr-1 inline-flex align-[-0.2em]',
    iconToneClass ?? 'text-current',
    !passive && 'group-data-[variant=default]/bubble:text-bubble-out-foreground',
  );

  if (passive) {
    return (
      <span data-slot="entity-inline-passive" className="inline font-medium text-foreground/85">
        <span className={iconWrapClass} aria-hidden>
          {icon}
        </span>
        {title}
      </span>
    );
  }

  const content = keepHead ? (
    <>
      <span className="whitespace-nowrap">
        <span className={iconWrapClass} aria-hidden>
          {icon}
        </span>
        <span className={LABEL_UNDERLINE}>{head}</span>
      </span>
      {tail ? <span className={LABEL_UNDERLINE}>{tail}</span> : null}
    </>
  ) : (
    <>
      <span className={iconWrapClass} aria-hidden>
        {icon}
      </span>
      {'\u2060'}
      <span className={LABEL_UNDERLINE}>{title}</span>
    </>
  );

  const anchor = (
    <a
      href={href}
      data-slot="entity-inline-link"
      data-link-handled="self"
      aria-label={title}
      onClick={(event) => {
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        ) {
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        'group/entity-link inline cursor-pointer wrap-anywhere font-medium text-info no-underline transition-colors',
        'group-data-[variant=default]/bubble:text-bubble-out-foreground',
        'focus-visible:outline-none focus-visible:underline',
      )}
    >
      {content}
    </a>
  );

  if (!preview) return anchor;

  return (
    <HoverCard>
      <HoverCardTrigger asChild>{anchor}</HoverCardTrigger>
      <HoverCardContent onClick={(event) => event.stopPropagation()}>{preview}</HoverCardContent>
    </HoverCard>
  );
}

/** Инлайн-скелетон на время подгрузки метаданных сущности (без скачка высоты строки). */
export function EntityInlineSkeleton() {
  return (
    <span
      data-slot="entity-inline-skeleton"
      aria-hidden
      className="inline-block h-[0.95em] w-32 animate-pulse rounded bg-foreground/10 align-[-0.15em] group-data-[variant=default]/bubble:bg-bubble-out-foreground/20"
    />
  );
}

/** Нейтральная инлайн-заглушка при отсутствии доступа к сущности или её удалении (без утечки названия). */
export function EntityInlineUnavailable({
  icon,
  label,
}: {
  /** Приглушённый значок типа сущности. */
  icon: ReactNode;
  /** Локализованная подпись «Задача недоступна» / «Письмо недоступно». */
  label: string;
}) {
  return (
    <span
      data-slot="entity-inline-unavailable"
      className="inline text-muted-foreground group-data-[variant=default]/bubble:text-bubble-out-accent"
    >
      <span className="mr-1 inline-flex align-[-0.2em]" aria-hidden>
        {icon}
      </span>
      {label}
    </span>
  );
}
