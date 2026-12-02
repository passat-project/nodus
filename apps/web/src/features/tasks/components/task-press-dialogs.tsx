import { useState } from 'react';
import type { PressRoundView, TaskDetail, WorkflowTransition } from '@nodus/contracts';
import { effectiveWindowSections, PRESS_WINDOW_SECTION_KINDS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';
import { Download, Undo2 } from 'lucide-react';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { formatDateTimeShort } from '../../../shared/lib/format.js';
import { TransitionWindow } from '../../../shared/workflow/transition-window/transition-window.js';
import { windowContextOf } from './task-transition-dialog.js';
import { transitionWindowError } from '../api/transitions-api.js';
import { useReturnPress, useSubmitPress } from '../api/press-api.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { downloadPressCsv, pressStateClass, pressStateLabel } from './task-press-format.js';

/** Есть ли у коллективной кнопки окно: разделы настраиваются в редакторе
 *  окна кнопки (#496), отдельного списка «что заполняет каждый» нет.
 *  Гейты добавляют свои разделы, чтобы участник мог их заполнить — сами
 *  условия проверяются при кворуме. */
export function pressHasWindow(transition: WorkflowTransition | null): boolean {
  if (!transition?.form) return false;
  return effectiveWindowSections(transition.form, { validators: [] }).some((section) =>
    (PRESS_WINDOW_SECTION_KINDS as readonly string[]).includes(section.kind),
  );
}

export function PressSubmitDialog({
  task,
  transition,
  open,
  onClose,
}: {
  task: TaskDetail;
  transition: WorkflowTransition;
  open: boolean;
  onClose: () => void;
}) {
  const submit = useSubmitPress(task.id);
  const { data: conversation } = useTaskConversation(task.id);
  const { data: definitions } = useCustomFieldDefinitions('task');

  return (
    <TransitionWindow
      open={open}
      mode="live"
      variant="press"
      transition={transition}
      context={windowContextOf(task, conversation?.id ?? null, definitions ?? [])}
      submitting={submit.isPending}
      error={submit.error ? transitionWindowError(submit.error) : null}
      title={ui.tasks.press.submitTitle}
      submitLabel={ui.tasks.press.send}
      onCancel={onClose}
      onSubmit={(body) => submit.mutate(body.form ?? {}, { onSuccess: onClose })}
    />
  );
}

/**
 * «Статусы участников»: постоянная таблица состава раунда. Чекбоксы видны
 * сразу (тем, кто вправе возвращать), а действие появляется после выбора.
 * По умолчанию в футере только «Выгрузить CSV» и «Закрыть» — окно не
 * превращается в панель управления. Ручное снятие участника убрано: состав
 * синхронизируется с составом задачи.
 */
export function PressAnalyticsDialog({
  taskId,
  press,
  open,
  onClose,
}: {
  taskId: string;
  press: PressRoundView;
  open: boolean;
  onClose: () => void;
}) {
  const returnEntries = useReturnPress(taskId);
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState('');

  const eligibleIds = press.entries
    .filter((entry) => entry.state === 'pressed')
    .map((entry) => entry.userId);
  const selecting = selected.length > 0;
  const allSelected = eligibleIds.length > 0 && selected.length === eligibleIds.length;
  const headerChecked = allSelected ? true : selecting ? 'indeterminate' : false;
  const pending = returnEntries.isPending;
  const gridCols = press.canReturn
    ? 'grid-cols-[24px_minmax(0,1.4fr)_100px_120px_minmax(0,1.2fr)]'
    : 'grid-cols-[minmax(0,1.4fr)_100px_120px_minmax(0,1.2fr)]';

  const toggle = (userId: string) =>
    setSelected((prev) => {
      const next = prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId];
      if (next.length === 0) setReason('');
      return next;
    });

  const clearSelection = () => {
    setSelected([]);
    setReason('');
  };

  const close = () => {
    clearSelection();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(value) => (value ? undefined : close())}>
      <DialogContent className="sm:max-w-2xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {ui.tasks.press.analyticsTitle} · {press.pressed}/{press.total}
          </DialogTitle>
        </DialogHeader>
        <div className="overflow-x-auto overflow-y-hidden rounded-lg border border-border">
          <div className="min-w-[560px]">
            <div
              className={`grid ${gridCols} gap-3 border-b border-border px-3 py-2 text-[12px] text-muted-foreground`}
            >
              {press.canReturn ? (
                <Checkbox
                  checked={headerChecked}
                  disabled={eligibleIds.length === 0}
                  aria-label={ui.tasks.press.selectAllPressed}
                  onCheckedChange={(value) => setSelected(value === true ? eligibleIds : [])}
                />
              ) : null}
              <span>{ui.tasks.press.employee}</span>
              <span>{ui.tasks.press.status}</span>
              <span>{ui.tasks.press.when}</span>
              <span>{ui.tasks.press.result}</span>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {press.entries.map((entry) => (
                <div
                  key={entry.userId}
                  className={`grid ${gridCols} items-center gap-3 border-b border-border/60 px-3 py-2 last:border-b-0`}
                >
                  {press.canReturn ? (
                    entry.state === 'pressed' ? (
                      <Checkbox
                        checked={selected.includes(entry.userId)}
                        aria-label={entry.displayName}
                        onCheckedChange={() => toggle(entry.userId)}
                      />
                    ) : (
                      <span />
                    )
                  ) : null}
                  <span className="flex min-w-0 items-center gap-2">
                    <PersonAvatar
                      name={entry.displayName}
                      avatarUrl={entry.avatarUrl}
                      className="size-6 shrink-0"
                    />
                    <span className="truncate text-sm">{entry.displayName}</span>
                  </span>
                  <span>
                    <span
                      className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${pressStateClass(entry)}`}
                    >
                      {pressStateLabel(entry, press.labels)}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {entry.pressedAt ? formatDateTimeShort(entry.pressedAt) : '—'}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {entry.result?.text || entry.returnReason || '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        {selecting ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <span className="text-[12px] text-muted-foreground">
              {ui.tasks.press.returnReasonLabel}
            </span>
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={ui.tasks.press.returnReasonPlaceholder}
              maxLength={500}
              className="min-h-16 text-sm"
            />
          </div>
        ) : null}
        <DialogFooter>
          {selecting ? (
            <>
              <Button variant="ghost" onClick={clearSelection}>
                {ui.tasks.press.returnCancel}
              </Button>
              <Button
                disabled={selected.length === 0 || reason.trim().length === 0 || pending}
                onClick={() =>
                  returnEntries.mutate(
                    { userIds: selected, reason: reason.trim() },
                    { onSuccess: clearSelection },
                  )
                }
              >
                <Undo2 className="size-4" />
                {ui.tasks.press.returnSelected}
                {selected.length > 0 ? ` · ${selected.length}` : ''}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => downloadPressCsv(press)}>
                <Download className="size-4" />
                {ui.tasks.press.exportCsv}
              </Button>
              <Button variant="ghost" onClick={close}>
                {ui.tasks.press.close}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
