import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Permission,
  WORK_CALENDAR_YEAR_MAX,
  WORK_CALENDAR_YEAR_MIN,
  mergeWorkCalendarSections,
  splitWorkCalendarIntoSections,
  ui,
  type WorkCalendarDay,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { calendarAvailableForModules } from '../../../../shared/api/calendar-available.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  useSaveWorkCalendarYear,
  useWorkCalendarYear,
  workCalendarYearOptions,
} from '../../../../shared/calendar/calendar-api.js';
import { calendarKeys } from '../../../../shared/calendar/calendar-keys.js';
import { FormUnsavedCloseDialog } from '../../../../shared/forms/form-stepper.js';
import {
  SettingsSplitDialog,
  type SettingsSplitSection,
} from '../../../../shared/ui/settings-split-dialog.js';
import {
  EMPTY_DRAFT,
  hasIncompleteDraftRows,
  serializeWorkCalendarDays,
  validateWorkCalendarDraft,
  type YearDraftState,
} from './work-calendar-draft.js';
import { WorkCalendarPanel, type WorkCalendarViewMode } from './work-calendar-panel.js';

const t = ui.calendar.workCalendar;

/** Отложенное действие после подтверждения сброса несохранённых изменений. */
type PendingDiscardAction = { kind: 'close' } | { kind: 'year'; year: number };

/**
 * Окно «Настройки календаря» на штатном `SettingsSplitDialog` (#2061):
 * открывается кнопкой-шестерёнкой в правом углу шапки Календаря.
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
  const queryClient = useQueryClient();
  const permissions = useAuthStore((s) => s.user?.permissions);
  const modules = useAuthStore((s) => s.user?.modules);
  const calendarAvailable = calendarAvailableForModules(modules);
  const canEdit = permissions?.includes(Permission.CALENDAR_MANAGE_ALL) ?? false;

  const [section, setSection] = useState('work_calendar');
  const [year, setYear] = useState<number>(() => initialYear ?? new Date().getFullYear());
  const [viewMode, setViewMode] = useState<WorkCalendarViewMode>(() => (canEdit ? 'list' : 'grid'));
  const [draft, setDraft] = useState<YearDraftState>(EMPTY_DRAFT);
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscardAction | null>(null);

  const syncedKeyRef = useRef<string | null>(null);
  const yearRef = useRef(year);
  yearRef.current = year;
  const nextRowIdRef = useRef(1);

  const query = useWorkCalendarYear(year, { enabled: open });
  const saveMutation = useSaveWorkCalendarYear();
  const isFreshYearData = Boolean(query.data) && !query.isPlaceholderData;

  useEffect(() => {
    if (!open) {
      syncedKeyRef.current = null;
      setDraft(EMPTY_DRAFT);
      setPendingDiscard(null);
      return;
    }
    const targetYear = initialYear ?? new Date().getFullYear();
    setYear(targetYear);
    setViewMode(canEdit ? 'list' : 'grid');
    const cached = queryClient.getQueryData<WorkCalendarDay[]>(
      calendarKeys.workCalendarYear(targetYear),
    );
    if (cached) {
      const split = splitWorkCalendarIntoSections(cached);
      setDraft({
        year: targetYear,
        holidays: split.holidays,
        transfers: split.transfers,
        touched: false,
      });
    }
  }, [open, initialYear, canEdit, queryClient]);

  // Предзагружаем соседние годы (year-1 и year+1), чтобы переключение стрелками было мгновенным.
  useEffect(() => {
    if (!open || !calendarAvailable) return;
    for (const neighbor of [year - 1, year + 1]) {
      if (neighbor < WORK_CALENDAR_YEAR_MIN || neighbor > WORK_CALENDAR_YEAR_MAX) continue;
      void queryClient.prefetchQuery(workCalendarYearOptions(neighbor));
    }
  }, [open, year, calendarAvailable, queryClient]);

  // Загружаем свежие данные выбранного года в черновик, строго игнорируя placeholder прошлого года.
  useEffect(() => {
    if (!open || !isFreshYearData || !query.data) return;
    const syncKey = `${year}:${query.dataUpdatedAt}`;
    if (syncedKeyRef.current === syncKey && draft.year === year) return;
    if (draft.year === year && draft.touched) return;
    syncedKeyRef.current = syncKey;
    const split = splitWorkCalendarIntoSections(query.data);
    setDraft({ year, holidays: split.holidays, transfers: split.transfers, touched: false });
  }, [open, year, isFreshYearData, query.data, query.dataUpdatedAt, draft.year, draft.touched]);

  const mergedDays = useMemo(
    () => mergeWorkCalendarSections(draft.holidays, draft.transfers),
    [draft.holidays, draft.transfers],
  );
  const serverSerialized = useMemo(
    () => (isFreshYearData && query.data ? JSON.stringify(query.data) : null),
    [isFreshYearData, query.data],
  );

  // Учитываем и изменённые даты, и незаполненные добавленные строки (чтобы не терять ввод и показывать валидацию).
  const isDirty = useMemo(() => {
    if (!canEdit || !draft.touched || draft.year !== year || serverSerialized === null)
      return false;
    if (hasIncompleteDraftRows(draft.holidays, draft.transfers)) return true;
    return serializeWorkCalendarDays(draft.holidays, draft.transfers) !== serverSerialized;
  }, [canEdit, draft, year, serverSerialized]);

  const validationError = useMemo(() => {
    if (!canEdit || !draft.touched || draft.year !== year || !isFreshYearData) return null;
    return validateWorkCalendarDraft(year, draft.holidays, draft.transfers);
  }, [canEdit, draft, year, isFreshYearData]);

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

  const applyYearChange = (nextYear: number) => {
    syncedKeyRef.current = null;
    setYear(nextYear);
    const cached = queryClient.getQueryData<WorkCalendarDay[]>(
      calendarKeys.workCalendarYear(nextYear),
    );
    if (cached) {
      const split = splitWorkCalendarIntoSections(cached);
      setDraft({
        year: nextYear,
        holidays: split.holidays,
        transfers: split.transfers,
        touched: false,
      });
    } else {
      setDraft((prev) => ({ ...prev, touched: false }));
    }
  };

  const handleYearChange = (nextYear: number) => {
    if (saveMutation.isPending) return;
    if (isDirty) {
      setPendingDiscard({ kind: 'year', year: nextYear });
      return;
    }
    applyYearChange(nextYear);
  };

  /** Безопасный мутатор черновика: игнорирует ввод, если год ещё грузится или идёт сохранение. */
  const updateDraft = (updater: (prev: YearDraftState) => YearDraftState) => {
    if (saveMutation.isPending) return;
    setDraft((prev) => (prev.year !== year ? prev : updater(prev)));
  };

  const handleSave = () => {
    const err = validateWorkCalendarDraft(year, draft.holidays, draft.transfers);
    if (err) {
      toast.error(err);
      return;
    }
    saveMutation.mutate(
      { year, body: { days: mergedDays } },
      {
        onSuccess: (res, vars) => {
          toast.success(t.savedSuccess(vars.year));
          // Защита от stale closure: обновляем локальный черновик, только если пользователь остался на том же году.
          if (yearRef.current !== vars.year) return;
          syncedKeyRef.current = null;
          const split = splitWorkCalendarIntoSections(res.days);
          setDraft({
            year: vars.year,
            holidays: split.holidays,
            transfers: split.transfers,
            touched: false,
          });
        },
        onError: (error) => {
          toast.error(error instanceof ApiError ? error.message : ui.common.saveError);
        },
      },
    );
  };

  const handleRequestClose = () => {
    if (isDirty) {
      setPendingDiscard({ kind: 'close' });
      return;
    }
    onClose();
  };

  const isInitialLoad = draft.year === null && query.isPending;
  const isSwitchingYear = draft.year !== null && draft.year !== year;

  return (
    <>
      <SettingsSplitDialog
        title={t.dialogTitle}
        subtitle={canEdit ? undefined : t.dialogSubtitleReadOnly}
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
          gridYear={draft.year ?? year}
          canEdit={canEdit}
          viewMode={viewMode}
          loading={isInitialLoad}
          switching={isSwitchingYear}
          saving={saveMutation.isPending}
          error={query.isError && !query.data}
          holidays={draft.holidays}
          transfers={draft.transfers}
          mergedDays={mergedDays}
          validationError={validationError}
          onYearChange={handleYearChange}
          onViewModeChange={setViewMode}
          onAddHoliday={() =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              holidays: [
                ...prev.holidays,
                { id: `hol-new:${nextRowIdRef.current++}`, date: '', name: '', recurring: false },
              ],
            }))
          }
          onUpdateHoliday={(id, patch) =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              holidays: prev.holidays.map((row) => (row.id === id ? { ...row, ...patch } : row)),
            }))
          }
          onRemoveHoliday={(id) =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              holidays: prev.holidays.filter((row) => row.id !== id),
            }))
          }
          onAddTransfer={() =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              transfers: [
                ...prev.transfers,
                { id: `tr-new:${nextRowIdRef.current++}`, offDate: '', workDate: '', name: '' },
              ],
            }))
          }
          onUpdateTransfer={(id, patch) =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              transfers: prev.transfers.map((row) => (row.id === id ? { ...row, ...patch } : row)),
            }))
          }
          onRemoveTransfer={(id) =>
            updateDraft((prev) => ({
              ...prev,
              touched: true,
              transfers: prev.transfers.filter((row) => row.id !== id),
            }))
          }
          onRetry={() => void query.refetch()}
        />
      </SettingsSplitDialog>

      <FormUnsavedCloseDialog
        open={pendingDiscard !== null}
        onStay={() => setPendingDiscard(null)}
        onDiscard={() => {
          const action = pendingDiscard;
          setPendingDiscard(null);
          if (action?.kind === 'year') applyYearChange(action.year);
          else onClose();
        }}
      />
    </>
  );
}
