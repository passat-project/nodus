import { ChevronRight, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { ui, type AssistantCompaction } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AssistantMarkdown } from './assistant-markdown.js';

const strings = ui.assistant;

function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  return `${Math.round(tokens / 1_000)}k`;
}

/**
 * Чип сжатия контекста (#1489): живой «Сжатие контекста…» и постоянный
 * шеврон «Контекст сжат · 104k → 15k» с раскрываемым структурированным саммари.
 */
export function AssistantCompactionChip({
  compaction,
  compacting = false,
  error = null,
}: {
  compaction?: AssistantCompaction | null;
  compacting?: boolean;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  if (compacting) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex w-fit items-center gap-1.5 rounded-lg bg-muted/40 px-2.5 py-1 text-label text-muted-foreground"
      >
        <Loader2 className="size-3 shrink-0 animate-spin" />
        <span className="leading-none pt-px">{strings.compactingChip}</span>
      </div>
    );
  }
  if (error) {
    return <div className="text-label text-muted-foreground">{error}</div>;
  }
  if (!compaction) return null;
  // SSE передаёт метаданные сжатия без текста дайджеста; пока полный текст
  // не загружен из истории, показываем статичный чип без пустого спойлера.
  if (compaction.digest.trim().length === 0) {
    return (
      <div
        data-assistant-compaction={compaction.id}
        className="flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted/40 px-2.5 py-1 text-left text-label text-muted-foreground"
      >
        <span>{strings.compactedTitle}</span>
        <span className="tabular-nums opacity-70">
          · {formatTokens(compaction.tokensBefore)} → {formatTokens(compaction.tokensAfter)}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        data-assistant-compaction={compaction.id}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted/40 px-2.5 py-1 text-left text-label text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        <span>{strings.compactedTitle}</span>
        <span className="tabular-nums opacity-70">
          · {formatTokens(compaction.tokensBefore)} → {formatTokens(compaction.tokensAfter)}
        </span>
      </button>
      {open ? (
        <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 text-label text-foreground/90">
          <div className="mb-1 font-medium text-muted-foreground">
            {strings.compactedSummaryLabel}
          </div>
          <AssistantMarkdown text={compaction.digest} />
        </div>
      ) : null}
    </div>
  );
}
