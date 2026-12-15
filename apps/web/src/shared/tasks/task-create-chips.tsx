import { ListChecks, Paperclip, Timer } from 'lucide-react';
import { useRef, useState } from 'react';
import type { CreationChip } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDuration } from '../lib/minutes.js';
import { DurationInput } from '../ui/duration-input.js';
import { withPlanned, type TaskCreateDraft } from './task-create-draft.js';

/**
 * Чипы-блоки внизу окна создания (#432, Р2, #1265): «Чек-лист» (лист поверх формы —
 * модель Битрикс24; лист рендерит окно, оно же гасит им Esc) и
 * «Планируемое время» (умный ввод длительности с подсказками и пресетами).
 * Включаются формой типа; чип без значения — приглушён, со значением — счётчик или «2 ч 30 м».
 */
export function TaskCreateChips({
  chips,
  draft,
  onChange,
  onOpenChecklist,
  filesCount = 0,
  onPickFiles,
}: {
  chips: readonly CreationChip[];
  draft: TaskCreateDraft;
  onChange: (draft: TaskCreateDraft) => void;
  onOpenChecklist: () => void;
  /** Число прикреплённых черновых файлов в окне создания (#495). */
  filesCount?: number;
  /** Выбор файлов кнопкой чипа «Файлы» (#495). */
  onPickFiles?: (files: File[]) => void;
}) {
  const [plannedOpen, setPlannedOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  if (chips.length === 0) return null;

  const planned =
    draft.plannedMinutes !== null
      ? formatDuration(draft.plannedMinutes, ui.tasks.hoursShort, ui.tasks.minutesShort)
      : null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.includes('checklist') ? (
        <button
          type="button"
          onClick={onOpenChecklist}
          className={cn(
            'flex h-8 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm transition-colors hover:bg-accent',
            draft.checklist.length > 0
              ? 'text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <ListChecks className="size-3.5" strokeWidth={1.75} />
          {draft.checklist.length > 0 ? (
            <span className="font-mono text-label-sm tabular-nums">{draft.checklist.length}</span>
          ) : null}
          {ui.taskCreate.chips.checklist}
        </button>
      ) : null}

      {chips.includes('planned') ? (
        plannedOpen ? (
          // dataEscLocal: Esc закрывает только поле ввода, не гася окно создания (gotchas).
          // errorPlacement="floating": ошибка не двигает соседний чип «Чек-лист» (#967).
          <DurationInput
            autoFocus
            dataEscLocal
            commitUnchanged
            value={draft.plannedMinutes}
            onCommit={(minutes) => {
              onChange(withPlanned(draft, minutes));
              setPlannedOpen(false);
            }}
            onCancel={() => setPlannedOpen(false)}
            ariaLabel={ui.tasks.plannedTime}
            placeholder={ui.tasks.plannedPlaceholder}
            errorPlacement="floating"
            className="h-8 w-40 text-label-sm"
          />
        ) : (
          <button
            type="button"
            onClick={() => setPlannedOpen(true)}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm transition-colors hover:bg-accent',
              planned ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Timer className="size-3.5" strokeWidth={1.75} />
            {planned ? (
              <span className="font-mono text-label-sm tabular-nums">{planned}</span>
            ) : null}
            {ui.taskCreate.chips.planned}
          </button>
        )
      ) : null}

      {chips.includes('files') && onPickFiles ? (
        <>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              if (picked.length > 0) onPickFiles(picked);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm transition-colors hover:bg-accent',
              filesCount > 0 ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Paperclip className="size-4" strokeWidth={1.75} />
            {filesCount > 0 ? (
              <span className="font-mono text-label-sm tabular-nums">{filesCount}</span>
            ) : null}
            {ui.taskCreate.chips.files}
          </button>
        </>
      ) : null}
    </div>
  );
}
