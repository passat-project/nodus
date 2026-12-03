import type { PollCreateBody } from '@nodus/contracts';
import { cleanPollText, pollTextDuplicateKey, ui } from '@nodus/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { cachedConversation } from './chat-queries.js';
import { usePollDialog, type PollDialogRequest } from './dialog-stores.js';
import { usePollEdit, pollErrorText } from './poll-mutations.js';
import { useSendChatMessage } from './send-message.js';

/**
 * Окно создания/правки опроса (#1121): вопрос, 2–12 вариантов, настройки
 * (несколько ответов, анонимность, переголосование, автозакрытие). Создание
 * идёт общим путём отправки сообщения (оптимистичный темп + WS-эхо), правка —
 * отдельным запросом до первого голоса.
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
  const [closeAtEnabled, setCloseAtEnabled] = useState(Boolean(edit?.closesAt));
  const [closeAt, setCloseAt] = useState(toLocalInput(edit?.closesAt ?? null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Индекс только что добавленного варианта: после рендера ставим курсор в его
  // строку, чтобы сразу печатать (владелец, 01.12.2026).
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

  const canAddOption = options.length < 12;

  function updateOption(index: number, value: string): void {
    setOptions((current) => current.map((option, i) => (i === index ? value : option)));
  }

  function addOption(): void {
    if (!canAddOption) return;
    const nextIndex = options.length;
    setOptions((current) => [...current, '']);
    setFocusIndex(nextIndex);
  }

  function removeOption(index: number): void {
    if (options.length <= 2) return;
    setOptions((current) => current.filter((_, i) => i !== index));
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
    const body: PollCreateBody = {
      question: cleanPollText(question),
      options: options.map((option) => cleanPollText(option)),
      multiple,
      anonymous: isDirect ? false : anonymous,
      revote,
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
      // Создание: тост даёт общий путь отправки — второй раз в форме не
      // дублируем. Правка: своего тоста нет, показываем причину здесь.
      setError(request.edit ? pollErrorText(submitError, ui.chat.poll.editError) : null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          {request.edit ? ui.chat.poll.editTitle : ui.chat.poll.createTitle}
        </DialogTitle>
      </DialogHeader>

      <form
        className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto pr-1"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{ui.chat.poll.question}</span>
          <Textarea
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder={ui.chat.poll.questionPlaceholder}
            maxLength={300}
            rows={2}
            autoFocus
          />
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{ui.chat.poll.options}</span>
          {options.map((option, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <Input
                id={`${formId}-option-${index}`}
                value={option}
                onChange={(event) => updateOption(index, event.target.value)}
                placeholder={`${ui.chat.poll.optionPlaceholder} ${index + 1}`}
                maxLength={100}
                aria-label={`${ui.chat.poll.optionPlaceholder} ${index + 1}`}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0 text-muted-foreground"
                aria-label={ui.chat.poll.removeOption}
                title={ui.chat.poll.removeOption}
                disabled={options.length <= 2}
                onClick={() => removeOption(index)}
              >
                <X className="size-4" strokeWidth={1.75} />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start text-muted-foreground"
            disabled={!canAddOption}
            onClick={addOption}
          >
            <Plus className="size-4" strokeWidth={1.75} />
            {ui.chat.poll.addOption}
          </Button>
        </div>

        <div className="flex flex-col gap-2.5">
          <SettingRow
            id="poll-multiple"
            checked={multiple}
            onCheckedChange={setMultiple}
            title={ui.chat.poll.multiple}
            hint={ui.chat.poll.multipleHint}
          />
          {isDirect ? (
            <p className="text-xs text-muted-foreground">{ui.chat.poll.anonymousDirectHint}</p>
          ) : (
            <SettingRow
              id="poll-anonymous"
              checked={anonymous}
              onCheckedChange={setAnonymous}
              title={ui.chat.poll.anonymous}
              hint={ui.chat.poll.anonymousHint}
            />
          )}
          <SettingRow
            id="poll-revote"
            checked={revote}
            onCheckedChange={setRevote}
            title={ui.chat.poll.revote}
            hint={ui.chat.poll.revoteHint}
          />
          <div className="flex flex-col gap-1.5">
            <SettingRow
              id="poll-close-at"
              checked={closeAtEnabled}
              onCheckedChange={setCloseAtEnabled}
              title={ui.chat.poll.closeAt}
              hint={ui.chat.poll.closeAtHint}
            />
            {closeAtEnabled ? (
              <Input
                type="datetime-local"
                value={closeAt}
                onChange={(event) => setCloseAt(event.target.value)}
                aria-label={ui.chat.poll.closeAt}
              />
            ) : null}
          </div>
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <DialogFooter>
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

function SettingRow({
  id,
  checked,
  onCheckedChange,
  title,
  hint,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  title: string;
  hint: string;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        className="mt-0.5"
      />
      <label htmlFor={id} className="flex cursor-pointer flex-col gap-0.5">
        <span className="text-sm">{title}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </label>
    </div>
  );
}

/** ISO → значение `<input type="datetime-local">` в локальном поясе. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
