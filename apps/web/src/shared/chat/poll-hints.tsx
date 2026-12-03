import type { PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Clock, Flag, ListChecks, Lock } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';

import { formatDateTimeShort } from '../lib/format.js';

/**
 * Подсказки опроса (#1121): настройки — иконки с мгновенной подсказкой
 * (Radix delayDuration=0), а закрытие и срок — видимым текстом, чтобы было
 * понятно, почему нельзя голосовать. Замок — анонимный, список — несколько
 * ответов, флажок — завершён, часы — срок.
 */
export function PollHints({ poll, closedNow }: { poll: PollView; closedNow: boolean }) {
  if (!poll.anonymous && !poll.multiple && !closedNow && !poll.closesAt) return null;
  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-current/70">
        {poll.anonymous ? <PollHint icon={Lock} text={ui.chat.poll.anonymousNote} /> : null}
        {poll.multiple ? <PollHint icon={ListChecks} text={ui.chat.poll.multipleNote} /> : null}
        {closedNow ? (
          <span className="inline-flex items-center gap-1">
            <Flag className="size-3.5" strokeWidth={2} aria-hidden />
            {ui.chat.poll.closed}
          </span>
        ) : poll.closesAt ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3.5" strokeWidth={2} aria-hidden />
            {ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))}
          </span>
        ) : null}
      </div>
    </TooltipProvider>
  );
}

function PollHint({ icon: Icon, text }: { icon: typeof Lock; text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-help items-center rounded-sm text-current/70 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          tabIndex={0}
          aria-label={text}
        >
          <Icon className="size-3.5" strokeWidth={2} aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}
