import { ui } from '@nodus/contracts';

/**
 * Утилиты форматирования для единой панели «Загрузки» (#1358):
 * умное усечение имени файла по середине (сохраняет расширение), компактный
 * размер файла, группировка по дням («Сегодня / Вчера / дата»), время и
 * семантический цвет букв расширения на нейтральной плашке.
 */

const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const shortDateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const fullDateFmt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/**
 * Разбить имя файла на основу и расширение (с точкой) для CSS-обрезки
 * (`truncate` на основе + `shrink-0` на расширении): расширение видно всегда
 * при любом `--ui-scale`, без двойного троеточия и потери ширины.
 */
export function splitFileName(name: string): { base: string; ext: string } {
  const lastDot = name.lastIndexOf('.');
  if (lastDot > 0 && lastDot < name.length - 1 && name.length - lastDot <= 10) {
    return { base: name.slice(0, lastDot), ext: name.slice(lastDot) };
  }
  return { base: name, ext: '' };
}

/**
 * Компактный размер скачанного файла в русской локали («148 КБ», «4,2 МБ»).
 * Возвращает null, если размер неизвестен (старые записи или ошибка загрузки).
 */
export function formatDownloadSize(sizeBytes?: number): string | null {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return null;
  }
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} Б`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) {
    return `${kb < 10 ? kb.toFixed(1).replace('.', ',') : Math.round(kb)} КБ`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb < 100 ? mb.toFixed(1).replace('.', ',') : Math.round(mb)} МБ`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(1).replace('.', ',')} ГБ`;
}

/** Время завершения загрузки в формате ЧЧ:ММ. */
export function formatDownloadTime(finishedAtMs: number): string {
  return timeFmt.format(new Date(finishedAtMs));
}

/** Ключ и подпись дневной группы («Сегодня» / «Вчера» / «10 дек»). */
export function downloadDayGroup(
  finishedAtMs: number,
  now: Date = new Date(),
): { key: string; label: string } {
  const date = new Date(finishedAtMs);
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((todayStart - dayStart) / 86_400_000);
  const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  if (diffDays === 0) return { key, label: ui.desktop.downloadsToday };
  if (diffDays === 1) return { key, label: ui.desktop.downloadsYesterday };
  if (date.getFullYear() === now.getFullYear()) {
    return { key, label: shortDateFmt.format(date).replace(/\.$/, '') };
  }
  return { key, label: fullDateFmt.format(date).replace(/\s*г\.?$/, '') };
}

/**
 * Семантический цвет текста расширения на спокойной нейтральной плашке
 * (`bg-muted border-border`, канон «Инструмент» — только токены темы).
 */
export function downloadExtensionColorClass(extension: string): string {
  const ext = extension.toLowerCase();
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'ods') {
    return 'text-success';
  }
  if (ext === 'pdf') return 'text-destructive';
  if (ext === 'docx' || ext === 'doc' || ext === 'rtf' || ext === 'odt') {
    return 'text-info';
  }
  if (
    ext === 'dwg' ||
    ext === 'dxf' ||
    ext === 'rvt' ||
    ext === 'nwc' ||
    ext === 'nwd' ||
    ext === 'ifc' ||
    ext === 'step' ||
    ext === 'stp'
  ) {
    return 'text-tone-violet';
  }
  if (ext === 'zip' || ext === 'rar' || ext === '7z' || ext === 'tar' || ext === 'gz') {
    return 'text-warning';
  }
  return 'text-muted-foreground';
}
