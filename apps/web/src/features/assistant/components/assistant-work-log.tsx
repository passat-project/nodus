import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ui, type AssistantNote, type AssistantToolCall } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { plural } from '../../../shared/lib/format.js';
import {
  buildWorkLog,
  formatWorkDuration,
  workLogActionCount,
} from '../model/assistant-work-log.js';
import { AssistantMarkdown } from './assistant-markdown.js';
import { AssistantReasoning } from './assistant-reasoning.js';
import { AssistantToolRows } from './assistant-tool-rows.js';

const strings = ui.assistant;

/**
 * Ход работы агента над ответом (#1422, конвенция агентных интерфейсов):
 * пока ответ готовится — реплики и вызовы видны в порядке событий, под ними
 * печатается пузырь; ответ завершён — всё сворачивается в ОДНУ строку
 * «Ход работы · 3 действия · 8 с», и в ленте остаются вопрос и ответ.
 * Клик по строке раскрывает ход в том же порядке.
 *
 * Ход без вызовов и реплик — только размышления: их собственный шеврон и
 * есть одна строка, вторая обёртка над ним не нужна.
 */
export function AssistantWorkLog({
  reasoning,
  notes,
  tools,
  streaming,
  workMs,
}: {
  reasoning: string | null;
  notes: readonly AssistantNote[];
  tools: readonly AssistantToolCall[];
  streaming: boolean;
  workMs: number | null;
}) {
  const [open, setOpen] = useState(false);
  const items = buildWorkLog(notes, tools);
  if (items.length === 0 && !reasoning) return null;

  const body = (
    <div className="flex flex-col gap-1.5">
      {reasoning ? <AssistantReasoning reasoning={reasoning} streaming={streaming} /> : null}
      {items.map((item) =>
        item.kind === 'note' ? (
          <AssistantMarkdown
            key={item.key}
            text={item.text}
            className="px-1.5 text-label text-muted-foreground"
          />
        ) : (
          <AssistantToolRows key={item.key} tools={item.tools} />
        ),
      )}
    </div>
  );
  if (streaming || items.length === 0) return <div className="mb-1.5 pl-9">{body}</div>;

  const actions = workLogActionCount(tools);
  const meta = [
    actions > 0 ? `${actions} ${plural(actions, strings.workLogActionForms)}` : null,
    workMs !== null
      ? formatWorkDuration(workMs, {
          seconds: strings.workLogSeconds,
          minutes: strings.workLogMinutes,
        })
      : null,
  ].filter(Boolean);
  return (
    <div className="mb-1.5 flex flex-col gap-1.5 pl-9">
      <button
        type="button"
        data-assistant-work-log
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted/40 px-2 py-1 text-left text-label text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        <span>{strings.workLogTitle}</span>
        {meta.map((part) => (
          <span key={part} className="tabular-nums opacity-70">
            · {part}
          </span>
        ))}
      </button>
      {open ? body : null}
    </div>
  );
}
