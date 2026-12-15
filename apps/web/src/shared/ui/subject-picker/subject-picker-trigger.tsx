import type { ButtonHTMLAttributes, Ref } from 'react';
import { Network, Shield, UserCheck, X } from 'lucide-react';
import {
  actorTokenKey,
  filtersStrings,
  type ActorToken,
  type UserListItem,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { actorTokenChipText } from '../../views/list-filters.js';
import { PersonAvatar } from '../person-avatar.js';

/** Мини-кружок для одного выбранного субъекта (аватар сотрудника или тематическая иконка). */
export function SubjectTokenBadge({
  token,
  label,
  user,
  stacked = false,
}: {
  token: ActorToken;
  label: string;
  user?: UserListItem;
  stacked?: boolean;
}) {
  const ring = stacked ? 'ring-2 ring-popover' : '';
  if (token.kind === 'user') {
    return (
      <PersonAvatar
        name={user?.displayName ?? label}
        avatarUrl={user?.avatarUrl ?? null}
        title={label}
        className={cn('size-5 shrink-0 text-[10px]', ring)}
        fallbackClass="text-[10px]"
      />
    );
  }
  const Icon = token.kind === 'me' ? UserCheck : token.kind === 'role' ? Shield : Network;
  return (
    <span
      title={label}
      className={cn(
        'inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-foreground',
        ring,
      )}
    >
      <Icon className="size-3" strokeWidth={1.75} />
    </span>
  );
}

/**
 * Кнопка-триггер `SubjectPicker` строго фиксированной высоты `h-8` (#1319):
 * - фон в едином тоне с `Input`/`SelectTrigger` (`bg-transparent dark:bg-input/30`);
 * - 1 выбранный → кружок + имя в 1 строку;
 * - ≥ 2 выбранных → компактный стек аватарок/иконок + счётчик, без растягивания попапа вниз.
 */
export function SubjectPickerTrigger({
  tokens,
  resolvedLabels,
  usersById,
  ariaLabel,
  onClear,
  className,
  ref,
  ...rest
}: {
  tokens: readonly ActorToken[];
  resolvedLabels: Readonly<Record<string, string>>;
  usersById: ReadonlyMap<string, UserListItem>;
  ariaLabel?: string;
  onClear: () => void;
  ref?: Ref<HTMLButtonElement>;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  const s = filtersStrings.subjectPicker;
  const allTitles = tokens.map((tok) => actorTokenChipText(tok, resolvedLabels));
  const maxVisibleAvatars = 4;
  const overflow = tokens.length - maxVisibleAvatars;

  return (
    <button
      ref={ref}
      type="button"
      aria-label={ariaLabel ?? s.placeholder}
      title={allTitles.length > 0 ? allTitles.join(', ') : undefined}
      {...rest}
      className={cn(
        'flex h-8 w-full items-center gap-1.5 overflow-hidden rounded-lg border border-input bg-transparent px-2 text-left text-xs transition-colors hover:border-border focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 focus-visible:outline-none dark:bg-input/30',
        className,
      )}
    >
      {tokens.length === 0 ? (
        <span className="truncate whitespace-nowrap text-muted-foreground">{s.placeholder}</span>
      ) : tokens.length === 1 ? (
        <>
          <SubjectTokenBadge
            token={tokens[0]!}
            label={allTitles[0]!}
            user={tokens[0]!.kind === 'user' ? usersById.get(tokens[0]!.id) : undefined}
          />
          <span className="min-w-0 flex-1 truncate text-foreground">{allTitles[0]}</span>
        </>
      ) : (
        <>
          <div className="flex shrink-0 items-center -space-x-1.5">
            {tokens.slice(0, maxVisibleAvatars).map((tok, i) => (
              <SubjectTokenBadge
                key={actorTokenKey(tok)}
                token={tok}
                label={allTitles[i]!}
                user={tok.kind === 'user' ? usersById.get(tok.id) : undefined}
                stacked
              />
            ))}
          </div>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">
            {overflow > 0 ? `+${overflow}` : `${s.selectedCount} ${tokens.length}`}
          </span>
        </>
      )}
      {tokens.length > 0 ? (
        <span
          role="button"
          tabIndex={0}
          aria-label={s.clear}
          onClick={(e) => {
            e.stopPropagation();
            onClear();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onClear();
            }
          }}
          className="ml-auto shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="size-3" strokeWidth={1.75} />
        </span>
      ) : null}
    </button>
  );
}

/** Верхняя полоса уже выбранных субъектов внутри открытого поповера `SubjectPicker`. */
export function SubjectSelectedStrip({
  tokens,
  resolvedLabels,
  usersById,
  onRemove,
  onClearAll,
}: {
  tokens: readonly ActorToken[];
  resolvedLabels: Readonly<Record<string, string>>;
  usersById: ReadonlyMap<string, UserListItem>;
  onRemove: (tok: ActorToken, label: string) => void;
  onClearAll: () => void;
}) {
  const s = filtersStrings.subjectPicker;
  if (tokens.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-muted/20 px-2 py-1.5">
      {tokens.map((tok) => {
        const text = actorTokenChipText(tok, resolvedLabels);
        return (
          <span
            key={actorTokenKey(tok)}
            className="inline-flex max-w-full items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-xs text-foreground"
          >
            <SubjectTokenBadge
              token={tok}
              label={text}
              user={tok.kind === 'user' ? usersById.get(tok.id) : undefined}
            />
            <span className="max-w-36 truncate">{text}</span>
            <button
              type="button"
              aria-label={`${s.removeTokenAria} ${text}`}
              onClick={() => onRemove(tok, text)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" strokeWidth={1.75} />
            </button>
          </span>
        );
      })}
      <button
        type="button"
        onClick={onClearAll}
        className="ml-auto px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        {s.clear}
      </button>
    </div>
  );
}
