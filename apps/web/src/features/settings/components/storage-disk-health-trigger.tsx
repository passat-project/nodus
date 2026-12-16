import { HardDrive } from 'lucide-react';
import { ui, type StorageDiskHealth, type StorageDiskHealthItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { plural } from '../../../shared/lib/format.js';

const strings = ui.portalSettings.storage;

/** Уровень визуальной семантики ресурса физического накопителя. */
export type DiskHealthTone = 'ok' | 'warning' | 'danger' | 'neutral';

/** Порог ресурса SSD (%), ниже которого статус переходит в критический. */
const LIFE_DANGER_THRESHOLD = 15;
/** Порог ресурса SSD (%), ниже которого статус переходит в предупреждение. */
const LIFE_WARNING_THRESHOLD = 30;
/** Порог температуры накопителя (°C) для предупреждения. */
const TEMP_WARNING_C = 65;
/** Порог температуры накопителя (°C) для критического статуса. */
const TEMP_DANGER_C = 75;

/** Вычисляет визуальный статус одного физического накопителя по S.M.A.R.T. и остатку жизни. */
export function resolveDiskTone(disk: StorageDiskHealthItem): DiskHealthTone {
  if (disk.smartPassed === false) return 'danger';
  if (disk.mediaErrors !== null && disk.mediaErrors > 0) return 'danger';
  if (disk.lifePercent !== null && disk.lifePercent < LIFE_DANGER_THRESHOLD) return 'danger';
  if (disk.temperatureC !== null && disk.temperatureC >= TEMP_DANGER_C) return 'danger';
  if (disk.lifePercent !== null && disk.lifePercent < LIFE_WARNING_THRESHOLD) return 'warning';
  if (disk.temperatureC !== null && disk.temperatureC >= TEMP_WARNING_C) return 'warning';
  if (disk.lifePercent !== null || disk.smartPassed === true) return 'ok';
  return 'neutral';
}

/** Возвращает наиболее серьёзный статус по всем дискам сервера. */
export function resolveOverallDiskTone(disks: StorageDiskHealthItem[]): DiskHealthTone {
  let best: DiskHealthTone = 'neutral';
  for (const d of disks) {
    const tone = resolveDiskTone(d);
    if (tone === 'danger') return 'danger';
    if (tone === 'warning') best = 'warning';
    else if (tone === 'ok' && best === 'neutral') best = 'ok';
  }
  return best;
}

/** Класс цвета текста процента ресурса / статуса по уровню состояния диска. */
export function diskHealthTextToneClass(tone: DiskHealthTone): string {
  if (tone === 'danger') return 'text-danger';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'ok') return 'text-success';
  return 'text-muted-foreground';
}

/** Класс цвета шкалы остатка ресурса диска. */
export function diskHealthBarToneClass(tone: DiskHealthTone): string {
  if (tone === 'danger') return 'bg-danger';
  if (tone === 'warning') return 'bg-warning';
  return 'bg-success';
}

/** Формирует короткое текстовое значение для одного диска (`88%`, `ОК`, `сбой` или `—`). */
function formatDiskShortValue(disk: StorageDiskHealthItem): string {
  if (disk.smartPassed === false) return strings.kpi.diskHealthFailShort;
  if (disk.lifePercent !== null) return `${disk.lifePercent}%`;
  const tone = resolveDiskTone(disk);
  if (tone === 'danger') return strings.kpi.diskHealthFailShort;
  if (tone === 'neutral') return '—';
  return strings.kpi.diskHealthOkShort;
}

/** Срок актуальности снимка S.M.A.R.T. (24 ч), после которого статус переходит в предупреждение. */
export const DISK_HEALTH_STALE_MS = 24 * 60 * 60 * 1000;

/** Проверяет, устарел ли снимок S.M.A.R.T. более чем на сутки. */
export function isDiskHealthStale(collectedAt: string): boolean {
  const collectedMs = Date.parse(collectedAt);
  return Number.isFinite(collectedMs) && Date.now() - collectedMs > DISK_HEALTH_STALE_MS;
}

/** Сортирует физические диски по уровню риска: сбой → ошибки → меньший ресурс → остальные. */
export function sortDisksByRisk(disks: StorageDiskHealthItem[]): StorageDiskHealthItem[] {
  return [...disks].sort((a, b) => {
    const rank = (d: StorageDiskHealthItem) => {
      if (d.smartPassed === false) return 0;
      if (d.mediaErrors !== null && d.mediaErrors > 0) return 1;
      if (d.lifePercent !== null) return 2;
      return 3;
    };
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    if (a.lifePercent !== null && b.lifePercent !== null && a.lifePercent !== b.lifePercent) {
      return a.lifePercent - b.lifePercent;
    }
    return a.device.localeCompare(b.device);
  });
}

/** Формирует нативную подсказку `title` со списком всех дисков сервера. */
function buildDiskHealthTooltip(disks: StorageDiskHealthItem[], stale: boolean): string {
  const lines = sortDisksByRisk(disks).map((d) => {
    const val = formatDiskShortValue(d);
    const temp = d.temperatureC !== null ? ` · ${d.temperatureC} °C` : '';
    return `${d.label} (${d.model}): ${val}${temp}`;
  });
  if (stale) lines.push(strings.dialogs.diskHealthStaleNotice);
  lines.push(strings.kpi.diskHealthTooltipHint);
  return lines.join('\n');
}

/**
 * Компактная кликабельная кнопка-индикатор состояния физических дисков (#1609):
 * - в узкой шапке KPI-карточки (`compact`): только минимальный ресурс `[иконка] 88%`
 *   (или `ОК` / `сбой` для HDD/ошибки) без счётчика дисков, чтобы не упираться в бордер
 *   даже в узкой 2×2-сетке правой панели (`@[1900px]/storage`);
 * - в широкой свёрнутой полосе (`compact = false`):
 *   - до 2 дисков: `NVMe 88% · SSD 94%`;
 *   - 3+ дисков: `3 диска · от 88%`.
 * По клику открывает окно подробной сводки `StorageDiskHealthDialog` со всеми накопителями.
 */
export function StorageDiskHealthTrigger({
  diskHealth,
  onOpen,
  compact = false,
  className,
}: {
  diskHealth: StorageDiskHealth | null | undefined;
  onOpen: () => void;
  /** Компактный режим для узкой шапки KPI-карточки (только минимальный ресурс без счётчика дисков). */
  compact?: boolean;
  className?: string;
}) {
  const disks = diskHealth?.disks ?? [];
  if (disks.length === 0) return null;

  const rawTone = resolveOverallDiskTone(disks);
  const stale = diskHealth ? isDiskHealthStale(diskHealth.collectedAt) : false;
  // Устаревший снимок (>24 ч) подсвечиваем предупреждением прямо на карточке, не перекрывая сбой.
  const overallTone: DiskHealthTone = stale && rawTone !== 'danger' ? 'warning' : rawTone;
  const lifeValues = disks.map((d) => d.lifePercent).filter((v): v is number => v !== null);
  const minLife = lifeValues.length > 0 ? Math.min(...lifeValues) : null;
  const hasSmartFail = disks.some((d) => d.smartPassed === false);
  const hasNonLifeDanger = rawTone === 'danger' && minLife === null;

  const shellToneClass =
    overallTone === 'danger'
      ? 'border-danger/40 bg-danger/10 text-danger hover:bg-danger/15'
      : overallTone === 'warning'
        ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
        : 'border-border/60 bg-muted/45 text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground';

  const compactLabel =
    hasSmartFail || hasNonLifeDanger
      ? strings.kpi.diskHealthFailShort
      : minLife !== null
        ? `${minLife}%`
        : rawTone === 'neutral'
          ? '—'
          : strings.kpi.diskHealthOkShort;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={strings.kpi.diskHealthOpenAria}
      title={buildDiskHealthTooltip(disks, stale)}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-label-xs transition-colors tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        shellToneClass,
        className,
      )}
    >
      <HardDrive
        className={cn('size-[0.8rem] shrink-0', diskHealthTextToneClass(overallTone))}
        strokeWidth={1.75}
        aria-hidden
      />
      {compact ? (
        <strong className={cn('font-semibold', diskHealthTextToneClass(overallTone))}>
          {compactLabel}
        </strong>
      ) : disks.length <= 2 ? (
        <span className="inline-flex items-center gap-1.5">
          {disks.map((d, idx) => {
            const tone = resolveDiskTone(d);
            return (
              <span key={`${d.device}-${idx}`} className="inline-flex items-center gap-1">
                {idx > 0 ? (
                  <span className="text-muted-foreground/60" aria-hidden>
                    ·
                  </span>
                ) : null}
                <span>{d.label}</span>
                <strong className={cn('font-semibold', diskHealthTextToneClass(tone))}>
                  {formatDiskShortValue(d)}
                </strong>
              </span>
            );
          })}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <span>
            {disks.length} {plural(disks.length, strings.kpi.disksWord)}
          </span>
          <span className="text-muted-foreground/60" aria-hidden>
            ·
          </span>
          {hasSmartFail || hasNonLifeDanger ? (
            <strong className="font-semibold text-danger">{strings.kpi.diskHealthFailShort}</strong>
          ) : minLife !== null ? (
            <strong className={cn('font-semibold', diskHealthTextToneClass(overallTone))}>
              {strings.kpi.diskHealthFromPrefix} {minLife}%
            </strong>
          ) : rawTone === 'neutral' ? (
            <strong className="font-semibold text-muted-foreground">—</strong>
          ) : (
            <strong className={cn('font-semibold', diskHealthTextToneClass(overallTone))}>
              {strings.kpi.diskHealthOkShort}
            </strong>
          )}
        </span>
      )}
    </button>
  );
}
