import type { PollView } from '@nodus/contracts';
import { cleanPollText, pollTextDuplicateKey, ui } from '@nodus/contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Input } from '@nodus/ui/components/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { usePollAddOption } from './poll-mutations.js';

/**
 * «+ Добавить вариант» в открытом опросе (#1121, #1359): чистая строка без
 * пунктирной рамки, выровненная по оси вариантов; ввод идёт в компактном окне,
 * чтобы высота пузыря в ленте оставалась стабильной.
 */
export function PollAddOptionAction({
  conversationId,
  messageId,
  options,
  showResults,
  mine,
  disabled,
}: {
  conversationId: string;
  messageId: string;
  /** Уже показанные варианты — локальная проверка дублей до запроса. */
  options: PollView['options'];
  /** Текущий вид карточки (для выравнивания плюса с чекбоксами или процентами). */
  showResults: boolean;
  /** Свой пузырь vs чужой — для точного оттенка акцента. */
  mine: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = usePollAddOption(conversationId);

  function submit(): void {
    const value = cleanPollText(text);
    if (!value || add.isPending) return;
    const key = pollTextDuplicateKey(value);
    if (options.some((option) => pollTextDuplicateKey(option.text) === key)) {
      setError(ui.chat.poll.optionDuplicate);
      return;
    }
    setError(null);
    add.mutate(
      { messageId, text: value },
      {
        onSuccess: () => {
          setOpen(false);
          setText('');
        },
      },
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={cn(
          '-mx-1.5 mt-0.5 w-[calc(100%+0.75rem)] items-center rounded-lg px-1.5 py-1.5 text-left text-sm transition-colors hover:bg-current/5 disabled:cursor-default disabled:opacity-50',
          mine ? 'text-bubble-out-accent' : 'text-info',
          showResults ? 'grid grid-cols-[2.1rem_minmax(0,1fr)] gap-x-2.5' : 'flex gap-2.5',
        )}
      >
        <span
          className={cn(
            'inline-flex items-center',
            showResults ? 'justify-end' : 'size-[0.9rem] justify-center',
          )}
          aria-hidden
        >
          <Plus className="size-[0.8rem]" strokeWidth={2.2} />
        </span>
        <span>{ui.chat.poll.addOption}</span>
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setText('');
            setError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-sm"
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{ui.chat.poll.addOption}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="poll-add-option" className="text-xs text-muted-foreground">
                {ui.chat.poll.addOptionPlaceholder}
              </label>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {text.length}/100
              </span>
            </div>
            <Input
              id="poll-add-option"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setError(null);
              }}
              maxLength={100}
              placeholder={ui.chat.poll.optionPlaceholder}
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
          </div>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-8 rounded-lg px-3 text-sm hover:bg-accent"
            >
              {ui.chat.poll.cancel}
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={!text.trim() || add.isPending}
              className="h-8 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {ui.chat.poll.addOptionSubmit}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
