import {
  mergeWorkCalendarSections,
  ui,
  type WorkCalendarHolidayDraft,
  type WorkCalendarTransferDraft,
} from '@nodus/contracts';

const t = ui.calendar.workCalendar;

/** Локальный черновик выбранного года: хранит год атомарно со строками, чтобы смена года не мигала ошибками. */
export interface YearDraftState {
  year: number | null;
  holidays: WorkCalendarHolidayDraft[];
  transfers: WorkCalendarTransferDraft[];
  touched: boolean;
}

export const EMPTY_DRAFT: YearDraftState = {
  year: null,
  holidays: [],
  transfers: [],
  touched: false,
};

/** Сериализует каноническое состояние года для точного сравнения «изменено ли». */
export function serializeWorkCalendarDays(
  holidays: readonly WorkCalendarHolidayDraft[],
  transfers: readonly WorkCalendarTransferDraft[],
): string {
  return JSON.stringify(mergeWorkCalendarSections(holidays, transfers));
}

/** Проверяет, есть ли в черновике незаполненные добавленные строки (без выбранной даты). */
export function hasIncompleteDraftRows(
  holidays: readonly WorkCalendarHolidayDraft[],
  transfers: readonly WorkCalendarTransferDraft[],
): boolean {
  return holidays.some((h) => !h.date) || transfers.some((tr) => !tr.offDate && !tr.workDate);
}

/** Валидирует черновик праздников и переносов выбранного года перед сохранением. */
export function validateWorkCalendarDraft(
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

/** Парсит `YYYY-MM-DD` в локальную дату для `DateTimePicker`. */
export function isoToLocalDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}

/** Преобразует локальную дату из `DateTimePicker` в `YYYY-MM-DD`. */
export function localDateToIso(date: Date | null): string {
  if (!date) return '';
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Форматирует `YYYY-MM-DD` в `ДД.ММ.ГГГГ (день недели)` для режима только чтения. */
export function formatRuDateWithWeekday(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const dt = new Date(`${iso}T00:00:00.000Z`);
  const dow = ui.common.weekdaysShort[(dt.getUTCDay() + 6) % 7] ?? '';
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} (${dow})`;
}

/** Собирает набор коллбэков правки строк праздников и переносов поверх `updateDraft`. */
export function createWorkCalendarDraftActions(
  updateDraft: (updater: (prev: YearDraftState) => YearDraftState) => void,
  nextId: () => number,
) {
  return {
    onAddHoliday: () =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        holidays: [
          ...prev.holidays,
          { id: `hol-new:${nextId()}`, date: '', name: '', recurring: false },
        ],
      })),
    onUpdateHoliday: (id: string, patch: Partial<WorkCalendarHolidayDraft>) =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        holidays: prev.holidays.map((row) => (row.id === id ? { ...row, ...patch } : row)),
      })),
    onRemoveHoliday: (id: string) =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        holidays: prev.holidays.filter((row) => row.id !== id),
      })),
    onAddTransfer: () =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        transfers: [
          ...prev.transfers,
          { id: `tr-new:${nextId()}`, offDate: '', workDate: '', name: '' },
        ],
      })),
    onUpdateTransfer: (id: string, patch: Partial<WorkCalendarTransferDraft>) =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        transfers: prev.transfers.map((row) => (row.id === id ? { ...row, ...patch } : row)),
      })),
    onRemoveTransfer: (id: string) =>
      updateDraft((prev) => ({
        ...prev,
        touched: true,
        transfers: prev.transfers.filter((row) => row.id !== id),
      })),
  };
}
