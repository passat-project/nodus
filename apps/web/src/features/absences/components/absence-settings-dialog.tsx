import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ABSENCE_REMINDER_DAYS_MAX,
  ABSENCE_URGENT_WORKDAYS_MAX,
  DEFAULT_ABSENCE_SETTINGS,
  PLANNABLE_ABSENCE_TYPES,
  ui,
  type AbsenceSettingsRules,
  type PlannableAbsenceType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { Switch } from '@nodus/ui/components/switch';

import { useAbsenceSettings, useUpdateAbsenceSettings } from '../api/absence-settings-api.js';
import { AbsenceTypeLabel } from './absence-dialog-fields.js';

interface DraftRule {
  reminderEnabled: boolean;
  reminderDays: string;
  urgentWorkdays: string;
}

type DraftRules = Record<PlannableAbsenceType, DraftRule>;

/** Преобразует сохранённые правила в строковый черновик для инпутов таблицы. */
function rulesToDraft(rules: AbsenceSettingsRules): DraftRules {
  const result = {} as DraftRules;
  for (const type of PLANNABLE_ABSENCE_TYPES) {
    const rule = rules[type];
    const fallbackDays = DEFAULT_ABSENCE_SETTINGS.rules[type].reminderDays ?? 7;
    result[type] = {
      reminderEnabled: rule.reminderDays !== null,
      reminderDays: String(rule.reminderDays ?? fallbackDays),
      urgentWorkdays: String(rule.urgentWorkdays),
    };
  }
  return result;
}

/** Проверяет корректность целого числа в заданном диапазоне. */
function parseIntInRange(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const num = Number(value.trim());
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

/**
 * Модальное окно настроек согласования и напоминаний по ТК РБ (`⚙`, #1485):
 * доступно только при `absence.manage` или `absence.approve`.
 * Хранит тумблер напоминаний сотруднику и таблицу порогов по 12 типам отсутствий.
 */
export function AbsenceSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = ui.absences.settings;
  const settingsQuery = useAbsenceSettings(open);
  const updateSettings = useUpdateAbsenceSettings();

  const [notifyEmployee, setNotifyEmployee] = useState(DEFAULT_ABSENCE_SETTINGS.notifyEmployee);
  const [draft, setDraft] = useState<DraftRules>(() =>
    rulesToDraft(DEFAULT_ABSENCE_SETTINGS.rules),
  );
  // Помечаем ручной ввод пользователя, чтобы фоновый refetch / WS обновлял stale-кэш, но не затирал правки.
  const touchedRef = useRef(false);
  const syncedUpdatedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      touchedRef.current = false;
      syncedUpdatedAtRef.current = null;
      return;
    }
    if (!settingsQuery.data || touchedRef.current) return;
    if (syncedUpdatedAtRef.current === settingsQuery.dataUpdatedAt) return;
    syncedUpdatedAtRef.current = settingsQuery.dataUpdatedAt;
    setNotifyEmployee(settingsQuery.data.notifyEmployee);
    setDraft(rulesToDraft(settingsQuery.data.rules));
  }, [open, settingsQuery.data, settingsQuery.dataUpdatedAt]);

  /** Обновляет одно поле правила типа отсутствия и фиксирует ручной ввод пользователя. */
  const updateRule = (type: PlannableAbsenceType, patch: Partial<DraftRule>) => {
    touchedRef.current = true;
    setDraft((prev) => ({ ...prev, [type]: { ...prev[type], ...patch } }));
  };

  /** Переключает тумблер уведомлений сотрудника и фиксирует ручной ввод пользователя. */
  const updateNotify = (next: boolean) => {
    touchedRef.current = true;
    setNotifyEmployee(next);
  };

  const parsed = useMemo(() => {
    let invalid = false;
    const rules = {} as AbsenceSettingsRules;
    for (const type of PLANNABLE_ABSENCE_TYPES) {
      const row = draft[type];
      const reminderDays = row.reminderEnabled
        ? parseIntInRange(row.reminderDays, 1, ABSENCE_REMINDER_DAYS_MAX)
        : null;
      const urgentWorkdays = parseIntInRange(row.urgentWorkdays, 0, ABSENCE_URGENT_WORKDAYS_MAX);
      if ((row.reminderEnabled && reminderDays === null) || urgentWorkdays === null) {
        invalid = true;
      } else {
        rules[type] = { reminderDays, urgentWorkdays };
      }
    }
    return { invalid, rules };
  }, [draft]);

  const isDirty = useMemo(() => {
    if (!settingsQuery.data) return false;
    if (notifyEmployee !== settingsQuery.data.notifyEmployee) return true;
    for (const type of PLANNABLE_ABSENCE_TYPES) {
      const saved = settingsQuery.data.rules[type];
      const cur = draft[type];
      const curDays = cur.reminderEnabled ? Number(cur.reminderDays) : null;
      const curUrgent = Number(cur.urgentWorkdays);
      if (saved.reminderDays !== curDays || saved.urgentWorkdays !== curUrgent) return true;
    }
    return false;
  }, [settingsQuery.data, notifyEmployee, draft]);

  const handleSave = () => {
    if (parsed.invalid || !isDirty || updateSettings.isPending) return;
    updateSettings.mutate({ notifyEmployee, rules: parsed.rules }, { onSuccess: () => onClose() });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={isDirty ? (event) => event.preventDefault() : undefined}
        className="flex max-h-[82vh] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        data-absence-settings-dialog
      >
        <DialogHeader className="shrink-0 flex-row items-start justify-between gap-2 px-5 pt-4 pb-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <DialogTitle className="text-base font-semibold">{t.title}</DialogTitle>
            <p className="text-xs text-muted-foreground">{t.subtitle}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.common.close}
            onClick={onClose}
            className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {settingsQuery.isLoading && !settingsQuery.data ? (
            <div className="flex flex-col gap-2.5">
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-48 w-full rounded-lg" />
            </div>
          ) : settingsQuery.isError ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm text-muted-foreground">{t.loadError}</p>
              <Button type="button" variant="ghost" onClick={() => void settingsQuery.refetch()}>
                {ui.absences.requests.retry}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg bg-muted/45 p-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    {t.notifyEmployeeLabel}
                  </span>
                  <span className="text-xs text-muted-foreground">{t.notifyEmployeeHint}</span>
                </div>
                <Switch
                  checked={notifyEmployee}
                  onCheckedChange={updateNotify}
                  aria-label={t.notifyEmployeeLabel}
                />
              </label>

              <div className="overflow-x-auto rounded-lg border border-border/70">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-muted-foreground">
                      <th className="px-3 py-2 font-medium whitespace-nowrap">{t.colType}</th>
                      <th className="w-44 px-3 py-2 font-medium whitespace-nowrap">
                        {t.colReminder}
                      </th>
                      <th className="w-44 px-3 py-2 font-medium whitespace-nowrap">
                        {t.colUrgent}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {PLANNABLE_ABSENCE_TYPES.map((type) => {
                      const row = draft[type];
                      const reminderInvalid =
                        row.reminderEnabled &&
                        parseIntInRange(row.reminderDays, 1, ABSENCE_REMINDER_DAYS_MAX) === null;
                      const urgentInvalid =
                        parseIntInRange(row.urgentWorkdays, 0, ABSENCE_URGENT_WORKDAYS_MAX) ===
                        null;
                      return (
                        <tr key={type} className="hover:bg-muted/25">
                          <td className="px-3 py-2 text-sm text-foreground">
                            <AbsenceTypeLabel type={type} />
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2">
                              <Switch
                                checked={row.reminderEnabled}
                                onCheckedChange={(checked) =>
                                  updateRule(type, { reminderEnabled: checked })
                                }
                                aria-label={`${ui.absences.types[type]}: ${t.colReminder}`}
                              />
                              {row.reminderEnabled ? (
                                <Input
                                  type="number"
                                  min={1}
                                  max={ABSENCE_REMINDER_DAYS_MAX}
                                  value={row.reminderDays}
                                  aria-invalid={reminderInvalid}
                                  aria-label={`${ui.absences.types[type]}: ${t.colReminder}`}
                                  onChange={(event) =>
                                    updateRule(type, { reminderDays: event.target.value })
                                  }
                                  className="h-7 w-20 font-mono text-xs tabular-nums"
                                />
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {t.reminderOff}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <Input
                              type="number"
                              min={0}
                              max={ABSENCE_URGENT_WORKDAYS_MAX}
                              value={row.urgentWorkdays}
                              aria-invalid={urgentInvalid}
                              aria-label={`${ui.absences.types[type]}: ${t.colUrgent}`}
                              onChange={(event) =>
                                updateRule(type, { urgentWorkdays: event.target.value })
                              }
                              className="h-7 w-20 font-mono text-xs tabular-nums"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p className="text-xs text-muted-foreground">{t.tkHint}</p>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 border-t border-border/60 px-5 py-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            disabled={!isDirty || parsed.invalid || updateSettings.isPending}
            onClick={handleSave}
          >
            {ui.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
