import type { PollCreateBody } from '@nodus/contracts';
import { cleanPollText, pollTextDuplicateKey, ui } from '@nodus/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';

import { cachedConversation } from './chat-queries.js';
import { usePollDialog, type PollDialogRequest } from './dialog-stores.js';
import { PollCreateOptionsSection, PollCreateSettingsSection } from './poll-create-sections.js';
import {
  computePresetDeadline,
  toLocalDateTimeInput,
  type PollDeadlinePreset,
} from './poll-deadline-presets.js';
import { pollErrorText, usePollEdit } from './poll-mutations.js';
import { useSendChatMessage } from './send-message.js';

/**
 * Окно создания/правки опроса (#1121, #1359): фиксированная высота (`Δh = 0px`),
 * вопрос со счётчиком, 2–12 вариантов с перестановкой, настройки на компактных
 * `Switch 28×16`, настройка добавления своих вариантов и пресеты автозакрытия.
 */
export function PollCreateDialogHost() {
  const request = usePollDialog((state) => state.request);
  const close = usePollDialog((state) => state.close);
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {request ? <PollCreateDialog request={request} onClose={close} /> : null}
    </Dialog>
  );
}

function PollCreateDialog({
  request,
  onClose,
}: {
  request: PollDialogRequest;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const formId = useId();
  const edit = request.edit?.poll;
  const isDirect = cachedConversation(queryClient, request.conversationId)?.type === 'direct';
  const send = useSendChatMessage(request.conversationId);
  const editPoll = usePollEdit(request.conversationId);

  const [question, setQuestion] = useState(edit?.question ?? '');
  const [options, setOptions] = useState<string[]>(
    edit ? edit.options.map((option) => option.text) : ['', ''],
  );
  const [multiple, setMultiple] = useState(edit?.multiple ?? false);
  const [anonymous, setAnonymous] = useState(isDirect ? false : (edit?.anonymous ?? false));
  const [revote, setRevote] = useState(edit?.revote ?? true);
  const [allowAddOptions, setAllowAddOptions] = useState(
    edit ? edit.allowAddOptions && !edit.anonymous : false,
  );
  const [closeAtEnabled, setCloseAtEnabled] = useState(Boolean(edit?.closesAt));
  const [deadlinePreset, setDeadlinePreset] = useState<PollDeadlinePreset>(
    edit?.closesAt ? 'custom' : 'today18',
  );
  const [closeAt, setCloseAt] = useState(toLocalDateTimeInput(edit?.closesAt ?? null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  useEffect(() => {
    if (focusIndex === null) return;
    const input = document.getElementById(`${formId}-option-${focusIndex}`);
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    setFocusIndex(null);
  }, [focusIndex, formId]);

  function updateOption(index: number, value: string): void {
    setOptions((current) => current.map((option, i) => (i === index ? value : option)));
  }

  function addOption(): void {
    if (options.length >= 12) return;
    const nextIndex = options.length;
    setOptions((current) => [...current, '']);
    setFocusIndex(nextIndex);
  }

  function removeOption(index: number): void {
    if (options.length <= 2) return;
    setOptions((current) => current.filter((_, i) => i !== index));
  }

  function moveOption(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= options.length) return;
    setOptions((current) => {
      const next = [...current];
      const moved = next[index]!;
      next[index] = next[target]!;
      next[target] = moved;
      return next;
    });
  }

  function handleAnonymousChange(next: boolean): void {
    setAnonymous(next);
    if (next) setAllowAddOptions(false);
  }

  function handlePreset(preset: PollDeadlinePreset): void {
    setDeadlinePreset(preset);
    if (preset !== 'custom') setCloseAt(computePresetDeadline(preset));
  }

  /** Включая автозакрытие без заданной даты, сразу подставляем значение активного пресета. */
  function handleCloseAtEnabledChange(next: boolean): void {
    setCloseAtEnabled(next);
    if (next && !closeAt) {
      const preset = deadlinePreset === 'custom' ? 'today18' : deadlinePreset;
      setDeadlinePreset(preset);
      setCloseAt(computePresetDeadline(preset));
    }
  }

  function validate(): string | null {
    const trimmedQuestion = question.trim();
    if (!trimmedQuestion) return ui.chat.poll.questionRequired;
    if (trimmedQuestion.length > 300) return ui.chat.poll.questionTooLong;
    const trimmedOptions = options.map((option) => option.trim());
    if (trimmedOptions.some((option) => option.length === 0)) return ui.chat.poll.optionsRequired;
    if (trimmedOptions.length < 2) return ui.chat.poll.optionsRequired;
    if (trimmedOptions.length > 12) return ui.chat.poll.optionsLimit;
    if (trimmedOptions.some((option) => option.length > 100)) return ui.chat.poll.optionTooLong;
    if (
      new Set(trimmedOptions.map((option) => pollTextDuplicateKey(option))).size !==
      trimmedOptions.length
    ) {
      return ui.chat.poll.optionDuplicate;
    }
    if (closeAtEnabled) {
      const at = new Date(closeAt);
      if (!closeAt || Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
        return ui.chat.poll.deadlinePast;
      }
    }
    return null;
  }

  async function submit(): Promise<void> {
    const issue = validate();
    if (issue) {
      setError(issue);
      return;
    }
    const effectiveAnonymous = isDirect ? false : anonymous;
    const body: PollCreateBody = {
      question: cleanPollText(question),
      options: options.map((option) => cleanPollText(option)),
      multiple,
      anonymous: effectiveAnonymous,
      revote,
      allowAddOptions: effectiveAnonymous ? false : allowAddOptions,
      closesAt: closeAtEnabled ? new Date(closeAt).toISOString() : null,
    };
    setBusy(true);
    setError(null);
    try {
      if (request.edit) {
        await editPoll.mutateAsync({ messageId: request.edit.messageId, body });
      } else {
        await send.mutateAsync({ text: body.question, poll: body });
      }
      onClose();
    } catch (submitError) {
      setError(request.edit ? pollErrorText(submitError, ui.chat.poll.editError) : null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent
      className="flex h-[min(38rem,85vh)] flex-col gap-3 sm:max-w-lg"
      showCloseButton={false}
      onInteractOutside={(event) => event.preventDefault()}
    >
      <DialogHeader className="shrink-0">
        <DialogTitle>
          {request.edit ? ui.chat.poll.editTitle : ui.chat.poll.createTitle}
        </DialogTitle>
      </DialogHeader>

      <form
        className="flex min-h-0 flex-1 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto pr-1">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${formId}-question`} className="text-sm font-medium">
                {ui.chat.poll.question}
              </label>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {question.length}/300
              </span>
            </div>
            <Textarea
              id={`${formId}-question`}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={ui.chat.poll.questionPlaceholder}
              maxLength={300}
              rows={2}
              className="resize-none"
              autoFocus
            />
          </div>

          <PollCreateOptionsSection
            formId={formId}
            options={options}
            onUpdate={updateOption}
            onAdd={addOption}
            onRemove={removeOption}
            onMove={moveOption}
            onFocusIndex={setFocusIndex}
          />

          <PollCreateSettingsSection
            isDirect={isDirect}
            multiple={multiple}
            onMultipleChange={setMultiple}
            anonymous={anonymous}
            onAnonymousChange={handleAnonymousChange}
            revote={revote}
            onRevoteChange={setRevote}
            allowAddOptions={allowAddOptions}
            onAllowAddOptionsChange={setAllowAddOptions}
            closeAtEnabled={closeAtEnabled}
            onCloseAtEnabledChange={handleCloseAtEnabledChange}
            deadlinePreset={deadlinePreset}
            onPreset={handlePreset}
            closeAt={closeAt}
            onCloseAtChange={(value) => {
              setCloseAt(value);
              setDeadlinePreset('custom');
            }}
          />
        </div>

        {error ? <p className="shrink-0 text-sm text-destructive">{error}</p> : null}

        <DialogFooter className="shrink-0">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {ui.chat.poll.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {request.edit ? ui.chat.poll.save : ui.chat.poll.send}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
