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
 * Подсказки опроса (#1121): только иконки, текст — во всплывающей подсказке
 * сразу при наведении (Radix delayDuration=0). Замок — анонимный, список с
 * галочками — несколько ответов, флажок — завершён, часы — срок.
 */
export function PollHints({ poll, closedNow }: { poll: PollView; closedNow: boolean }) {
  if (!poll.anonymous && !poll.multiple && !closedNow && !poll.closesAt) return null;
  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {poll.anonymous ? <PollHint icon={Lock} text={ui.chat.poll.anonymousNote} /> : null}
        {poll.multiple ? <PollHint icon={ListChecks} text={ui.chat.poll.multipleNote} /> : null}
        {closedNow ? (
          <PollHint icon={Flag} text={ui.chat.poll.closed} />
        ) : poll.closesAt ? (
          <PollHint icon={Clock} text={ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))} />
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
