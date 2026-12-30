import { CalendarDays } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Permission,
  mergeWorkCalendarSections,
  splitWorkCalendarIntoSections,
  ui,
  type WorkCalendarHolidayDraft,
  type WorkCalendarTransferDraft,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  useSaveWorkCalendarYear,
  useWorkCalendarYear,
} from '../../../../shared/calendar/calendar-api.js';
import { FormUnsavedCloseDialog } from '../../../../shared/forms/form-stepper.js';
import {
  SettingsSplitDialog,
  type SettingsSplitSection,
} from '../../../../shared/ui/settings-split-dialog.js';
import { WorkCalendarPanel, type WorkCalendarViewMode } from './work-calendar-panel.js';

const t = ui.calendar.workCalendar;

/** Сериализует каноническое состояние года для точного сравнения «изменено ли». */
function serializeDays(
  holidays: readonly WorkCalendarHolidayDraft[],
  transfers: readonly WorkCalendarTransferDraft[],
): string {
  return JSON.stringify(mergeWorkCalendarSections(holidays, transfers));
}

/** Валидирует черновик праздников и переносов выбранного года перед сохранением. */
function validateDraft(
  year: number,
  holidays: readonly WorkCalendarHolidayDraft[],
  transfers: readonly WorkCalendarTransferDraft[],
): string | null {
  const prefix = `${year}-`;
  const seen = new Set<string>();
  const checkDate = (date: string): string | null => {
    if (!date) return t.validationDateRequired;
    if (!date.startsWith(prefix)) return t.validationWrongYear(year);
    if (seen.has(date)) return t.validationDuplicateDate(date);
    seen.add(date);
    return null;
  };
  for (const h of holidays) {
    const err = checkDate(h.date);
    if (err) return err;
  }
  for (const tr of transfers) {
    if (!tr.offDate && !tr.workDate) return t.validationDateRequired;
    if (tr.offDate && tr.workDate && tr.offDate === tr.workDate) {
      return t.validationSameTransferDate;
    }
    if (tr.offDate) {
      const err = checkDate(tr.offDate);
      if (err) return err;
    }
    if (tr.workDate) {
      const err = checkDate(tr.workDate);
      if (err) return err;
    }
  }
  return null;
}

/**
 * Окно «Настройки календаря» на штатном `SettingsSplitDialog` (#2061):
 * открывается кнопкой-шестерёнкой в правом углу шапки Календаря.
 * Слева — вертикальная колонка разделов настроек, справа — рабочая панель «Производственный календарь».
 * Просмотр доступен всем сотрудникам; редактирование — по праву `calendar.manage_all`.
 */
export function CalendarSettingsDialog({
  open,
  initialYear,
  onClose,
}: {
  open: boolean;
  initialYear?: number;
  onClose: () => void;
}) {
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canEdit = permissions?.includes(Permission.CALENDAR_MANAGE_ALL) ?? false;

  const [section, setSection] = useState('work_calendar');
  const [year, setYear] = useState<number>(() => initialYear ?? new Date().getFullYear());
  const [viewMode, setViewMode] = useState<WorkCalendarViewMode>(() => (canEdit ? 'list' : 'grid'));
  const [holidays, setHolidays] = useState<WorkCalendarHolidayDraft[]>([]);
  const [transfers, setTransfers] = useState<WorkCalendarTransferDraft[]>([]);
  const [confirmClose, setConfirmClose] = useState(false);

  // Отслеживаем ручной ввод и синхронизацию с сервером, чтобы не затирать правки при фоновом рефетче.
  const touchedRef = useRef(false);
  const syncedKeyRef = useRef<string | null>(null);
  const nextRowIdRef = useRef(1);

  const query = useWorkCalendarYear(year, { enabled: open });
  const saveMutation = useSaveWorkCalendarYear();

  // Сбрасываем состояние при закрытии окна.
  useEffect(() => {
    if (!open) {
      touchedRef.current = false;
      syncedKeyRef.current = null;
      setConfirmClose(false);
      return;
    }
    if (initialYear !== undefined) setYear(initialYear);
    setViewMode(canEdit ? 'list' : 'grid');
  }, [open, initialYear, canEdit]);

  // Загружаем данные выбранного года в локальный черновик.
  useEffect(() => {
    if (!open || !query.data || touchedRef.current) return;
    const syncKey = `${year}:${query.dataUpdatedAt}`;
    if (syncedKeyRef.current === syncKey) return;
    syncedKeyRef.current = syncKey;
    const split = splitWorkCalendarIntoSections(query.data);
    setHolidays(split.holidays);
    setTransfers(split.transfers);
  }, [open, year, query.data, query.dataUpdatedAt]);

  const mergedDays = useMemo(
    () => mergeWorkCalendarSections(holidays, transfers),
    [holidays, transfers],
  );

  const serverSerialized = useMemo(
    () => (query.data ? JSON.stringify(query.data) : null),
    [query.data],
  );
  const isDirty = useMemo(() => {
    if (!canEdit || serverSerialized === null) return false;
    return serializeDays(holidays, transfers) !== serverSerialized;
  }, [canEdit, serverSerialized, holidays, transfers]);

  const validationError = useMemo(() => {
    if (!canEdit || !isDirty) return null;
    return validateDraft(year, holidays, transfers);
  }, [canEdit, isDirty, year, holidays, transfers]);

  const sections = useMemo<readonly SettingsSplitSection[]>(
    () => [
      {
        id: 'work_calendar',
        label: t.sectionWorkCalendar,
        icon: CalendarDays,
        badge: mergedDays.length || undefined,
      },
    ],
    [mergedDays.length],
  );

  if (!open) return null;

  const markTouched = () => {
    touchedRef.current = true;
  };

  const handleYearChange = (nextYear: number) => {
    touchedRef.current = false;
    syncedKeyRef.current = null;
    setYear(nextYear);
  };

  const handleSave = () => {
    const err = validateDraft(year, holidays, transfers);
    if (err) {
      toast.error(err);
      return;
    }
    saveMutation.mutate(
      { year, body: { days: mergedDays } },
      {
        onSuccess: (res) => {
          touchedRef.current = false;
          syncedKeyRef.current = null;
          const split = splitWorkCalendarIntoSections(res.days);
          setHolidays(split.holidays);
          setTransfers(split.transfers);
          toast.success(t.savedSuccess(year));
        },
        onError: (error) => {
          toast.error(error instanceof ApiError ? error.message : ui.common.saveError);
        },
      },
    );
  };

  const handleRequestClose = () => {
    if (isDirty) {
      setConfirmClose(true);
      return;
    }
    onClose();
  };

  return (
    <>
      <SettingsSplitDialog
        title={t.dialogTitle}
        subtitle={canEdit ? t.dialogSubtitle : t.dialogSubtitleReadOnly}
        size="wide"
        sectionsLabel={t.sectionsLabel}
        sections={sections}
        active={section}
        onActivate={setSection}
        onClose={handleRequestClose}
        danger={
          isDirty ? (
            <span className="text-xs text-muted-foreground">{t.unsavedHint}</span>
          ) : undefined
        }
        actions={
          canEdit ? (
            <>
              <Button type="button" variant="ghost" onClick={handleRequestClose}>
                {ui.common.cancel}
              </Button>
              <Button
                type="button"
                disabled={!isDirty || Boolean(validationError) || saveMutation.isPending}
                onClick={handleSave}
                data-wc-save-btn
              >
                {saveMutation.isPending ? t.saving : t.save}
              </Button>
            </>
          ) : undefined
        }
      >
        <WorkCalendarPanel
          year={year}
          canEdit={canEdit}
          viewMode={viewMode}
          loading={query.isPending && !query.data}
          error={query.isError && !query.data}
          holidays={holidays}
          transfers={transfers}
          mergedDays={mergedDays}
          validationError={validationError}
          onYearChange={handleYearChange}
          onViewModeChange={setViewMode}
          onAddHoliday={() => {
            markTouched();
            setHolidays((prev) => [
              ...prev,
              { id: `hol-new:${nextRowIdRef.current++}`, date: '', name: '', recurring: false },
            ]);
          }}
          onUpdateHoliday={(id, patch) => {
            markTouched();
            setHolidays((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
          }}
          onRemoveHoliday={(id) => {
            markTouched();
            setHolidays((prev) => prev.filter((row) => row.id !== id));
          }}
          onAddTransfer={() => {
            markTouched();
            setTransfers((prev) => [
              ...prev,
              { id: `tr-new:${nextRowIdRef.current++}`, offDate: '', workDate: '', name: '' },
            ]);
          }}
          onUpdateTransfer={(id, patch) => {
            markTouched();
            setTransfers((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
          }}
          onRemoveTransfer={(id) => {
            markTouched();
            setTransfers((prev) => prev.filter((row) => row.id !== id));
          }}
          onRetry={() => void query.refetch()}
        />
      </SettingsSplitDialog>

      <FormUnsavedCloseDialog
        open={confirmClose}
        onStay={() => setConfirmClose(false)}
        onDiscard={() => {
          setConfirmClose(false);
          onClose();
        }}
      />
    </>
  );
}
