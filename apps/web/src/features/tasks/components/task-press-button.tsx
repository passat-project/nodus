import { useEffect, useRef, useState } from 'react';
import { UsersRound } from 'lucide-react';
import type { PressEntryView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { useActionBarCompact } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { PressRing } from './task-press.js';

/** Кто уже нажал: имя и фото для компактной ленты в поповере. */
export type PressParticipant = Pick<PressEntryView, 'displayName' | 'avatarUrl'>;

function PressStatusContent({
  participants = [],
  onOpenStatuses,
  onMouseEnter,
  onMouseLeave,
  onOpenAutoFocus,
}: {
  participants?: readonly PressParticipant[];
  onOpenStatuses: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onOpenAutoFocus: (event: Event) => void;
}) {
  return (
    <PopoverContent
      side="top"
      align="start"
      className="w-44 p-2"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onOpenAutoFocus={onOpenAutoFocus}
    >
      <Button
        type="button"
        variant="ghost"
        className="h-auto w-full flex-row items-center justify-between gap-2 px-2.5 py-2 whitespace-normal"
        aria-label={ui.tasks.press.analyticsTitle}
        onClick={onOpenStatuses}
      >
        <span className="flex shrink-0 items-center self-stretch">
          <UsersRound className="size-4 shrink-0" strokeWidth={1.75} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
          <span className="text-[12px] font-medium text-muted-foreground">
            {ui.tasks.press.participants}
          </span>
          {participants.length > 0 ? (
            <span className="flex min-w-0 items-center gap-1">
              {participants.slice(0, 5).map((participant, index) => (
                <PersonAvatar
                  key={`${participant.displayName}-${index}`}
                  name={participant.displayName}
                  avatarUrl={participant.avatarUrl}
                  title={participant.displayName}
                  className="size-[18px] shrink-0 ring-2 ring-popover"
                  fallbackClass="text-[9px]"
                />
              ))}
              {participants.length > 5 ? (
                <CountBadge
                  count={participants.length - 5}
                  prefix="+"
                  size="xs"
                  tone="muted"
                  title={`${ui.tasks.press.moreParticipants} ${participants.length - 5}`}
                  className="ring-2 ring-popover"
                />
              ) : null}
            </span>
          ) : null}
        </span>
      </Button>
    </PopoverContent>
  );
}

/**
 * Прогресс без действия нажатия: кольцо + счётчик для ответственного,
 * уже нажавшего и зрителей. Кнопка нажатия скрыта, но «Статусы участников»
 * остаются доступны до конца раунда.
 */
export function TaskPressStatus({
  pressed,
  total,
  participants = [],
  onOpenStatuses,
}: {
  pressed: number;
  total: number;
  participants?: readonly PressParticipant[];
  onOpenStatuses: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [byHover, setByHover] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const show = () => {
    cancelClose();
    setOpen(true);
  };
  const hide = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };
  useEffect(() => cancelClose, []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${ui.tasks.press.analyticsTitle}: ${pressed} / ${total}`}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onMouseEnter={() => {
            setByHover(true);
            show();
          }}
          onMouseLeave={() => {
            setByHover(false);
            hide();
          }}
          onClick={() => setByHover(false)}
        >
          <PressRing pressed={pressed} total={total} />
          <span className="self-center font-mono text-label leading-none tabular-nums">
            {pressed}/{total}
          </span>
        </button>
      </PopoverTrigger>
      <PressStatusContent
        participants={participants}
        onOpenStatuses={() => {
          setOpen(false);
          onOpenStatuses();
        }}
        onMouseEnter={show}
        onMouseLeave={hide}
        onOpenAutoFocus={(event) => {
          if (byHover) event.preventDefault();
        }}
      />
    </Popover>
  );
}

/**
 * Коллективная кнопка (#434): название нажимается, кольцо прогресса —
 * отдельная зона статусов участников. Кольцо не вложено в кнопку нажатия
 * (невалидный HTML и конфликт кликов): две соседние кнопки в одной пилюле.
 * Наведение на кольцо открывает поповер с прогрессом и входом «Статусы
 * участников»; клик по названию выполняет обычное нажатие.
 */
export function TaskPressButton({
  name,
  pressed,
  total,
  participants = [],
  main,
  onPress,
  onOpenStatuses,
}: {
  name: string;
  pressed: number;
  total: number;
  participants?: readonly PressParticipant[];
  main: boolean;
  onPress: () => void;
  onOpenStatuses: () => void;
}) {
  const compact = useActionBarCompact();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [byHover, setByHover] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const show = () => {
    cancelClose();
    setOpen(true);
  };
  const hide = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };
  useEffect(() => cancelClose, []);

  const tone = main
    ? 'bg-primary text-primary-foreground hover:bg-primary-hover'
    : 'text-muted-foreground hover:bg-accent hover:text-foreground';

  return (
    <div
      role="group"
      aria-label={name}
      data-action-primary={main ? '' : undefined}
      className={cn(
        'inline-flex h-9 items-stretch overflow-hidden rounded-md border border-transparent text-sm font-medium transition-colors',
        isMobile ? 'w-full min-w-0' : 'shrink-0',
        tone,
      )}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) setByHover(false);
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${ui.tasks.press.analyticsTitle}: ${pressed} / ${total}`}
            className="flex shrink-0 items-center justify-center self-stretch rounded-l-md pr-1 pl-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            onMouseEnter={() => {
              setByHover(true);
              show();
            }}
            onMouseLeave={() => {
              setByHover(false);
              hide();
            }}
            onClick={() => {
              setByHover(false);
            }}
          >
            <PressRing pressed={pressed} total={total} />
          </button>
        </PopoverTrigger>
        <PressStatusContent
          participants={participants}
          onOpenStatuses={() => {
            setOpen(false);
            onOpenStatuses();
          }}
          onMouseEnter={show}
          onMouseLeave={hide}
          onOpenAutoFocus={(event) => {
            if (byHover) event.preventDefault();
          }}
        />
      </Popover>
      <button
        type="button"
        aria-label={name}
        title={name}
        onClick={onPress}
        className="flex min-w-0 items-center gap-2 rounded-r-md pr-3 pl-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span
          className={cn(
            'whitespace-nowrap',
            (isMobile || !main) && 'min-w-0 truncate',
            !main && 'max-w-36 @max-[420px]:max-w-24',
            !main && '@max-[420px]:hidden',
            compact && !main && 'hidden',
          )}
        >
          {name}
        </span>
        <span className="self-center font-mono text-label leading-none tabular-nums">
          {pressed}/{total}
        </span>
      </button>
    </div>
  );
}
