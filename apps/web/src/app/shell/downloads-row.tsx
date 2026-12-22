import { File, Folder } from 'lucide-react';
import { useState } from 'react';
import { fileExtension, ui, type DownloadEntry } from '@nodus/contracts';
import { toast } from 'sonner';
import { cn } from '@nodus/ui/lib/utils';

import {
  usesDownloadIdProtocol,
  type DesktopDownloadOpenResult,
} from '../../shared/desktop/desktop-bridge.js';
import {
  downloadExtensionColorClass,
  formatDownloadSize,
  formatDownloadTime,
  splitFileName,
} from './downloads-format.js';
import type { ActiveDownload } from './downloads-store.js';

/** Длина окружности кольца прогресса внутри плашки формата 32×32 (r=13). */
const BADGE_RING_RADIUS = 13;
const BADGE_RING_CIRCUMFERENCE = 2 * Math.PI * BADGE_RING_RADIUS;

/**
 * Плашка формата файла (Вариант 3, #1358): чётный квадрат `size-8` со
 * спокойным фоном `bg-muted`, тонкой рамкой и семантическим цветом букв
 * расширения (XLSX — зелёный, PDF — красный, DOCX — синий, DWG — фиолетовый).
 * Во время скачивания рисует плавное кольцо прогресса без перемонтирования DOM.
 */
export function DownloadFormatBadge({
  fileName,
  downloading = false,
  percent = null,
}: {
  fileName: string;
  downloading?: boolean;
  percent?: number | null;
}) {
  if (downloading) {
    const known = typeof percent === 'number' && Number.isFinite(percent);
    const clamped = known ? Math.min(100, Math.max(0, Math.round(percent))) : 28;
    const offset = BADGE_RING_CIRCUMFERENCE - (clamped / 100) * BADGE_RING_CIRCUMFERENCE;
    return (
      <span
        aria-hidden
        className="relative flex size-8 shrink-0 items-center justify-center rounded-lg"
      >
        <svg className={cn('size-8 -rotate-90', !known && 'animate-spin')} viewBox="0 0 32 32">
          <circle
            cx="16"
            cy="16"
            r={BADGE_RING_RADIUS}
            fill="var(--muted)"
            stroke="var(--border)"
            strokeWidth="2"
          />
          <circle
            cx="16"
            cy="16"
            r={BADGE_RING_RADIUS}
            fill="none"
            stroke="var(--primary)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={BADGE_RING_CIRCUMFERENCE}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-150 ease-out"
          />
        </svg>
        {known ? (
          <span className="absolute font-mono text-[9px] font-semibold text-foreground tabular-nums optical-center">
            {clamped}
          </span>
        ) : null}
      </span>
    );
  }

  const extension = fileExtension(fileName);
  const colorClass = extension ? downloadExtensionColorClass(extension) : 'text-muted-foreground';
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted font-mono text-[10px] font-semibold tracking-tight uppercase select-none optical-center',
        colorClass,
      )}
    >
      {extension ? extension.slice(0, 4) : <File className="size-4" strokeWidth={1.75} />}
    </span>
  );
}

/** Имя файла с приклеенным расширением: обрезка идёт точно по ширине контейнера
 *  без двойного троеточия, расширение `.xlsx`/`.pdf` видно всегда (#1358). */
function FileNameLabel({ name, muted = false }: { name: string; muted?: boolean }) {
  const { base, ext } = splitFileName(name);
  return (
    <div
      className={cn(
        'flex min-w-0 text-[13px] leading-tight font-medium text-foreground',
        muted && 'opacity-70',
      )}
      title={name}
    >
      <span className="truncate">{base}</span>
      {ext ? <span className="shrink-0">{ext}</span> : null}
    </div>
  );
}

/**
 * Строка активной загрузки в процессе (#1358): плашка с круговым прогрессом,
 * имя файла с видимым расширением и тонкая полоска прогресса (без мерцания DOM).
 */
export function ActiveDownloadRow({ item }: { item: ActiveDownload }) {
  const known = typeof item.percent === 'number' && Number.isFinite(item.percent);
  const clamped = known ? Math.min(100, Math.max(0, Math.round(item.percent!))) : 0;

  return (
    <div data-download-active className="flex items-center gap-2.5 rounded-lg px-2 py-2">
      <DownloadFormatBadge fileName={item.fileName} downloading percent={item.percent} />
      <div className="min-w-0 flex-1">
        <FileNameLabel name={item.fileName} />
        <div
          data-download-progress
          className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"
          aria-hidden
        >
          {known ? (
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-150 ease-out"
              style={{ width: `${clamped}%` }}
            />
          ) : (
            <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Строка завершённой загрузки (#1358): плашка формата · умное имя файла +
 * компактная строка «время · размер» (или красная ошибка) · справа всегда
 * тихая иконка папки `Folder` («Показать в папке»). Клик по успешной строке
 * открывает файл через безопасную команду моста (`download_open`).
 */
export function CompletedDownloadRow({
  entry,
  justNow = false,
  onReveal,
  onOpen,
}: {
  entry: DownloadEntry;
  /** В компактном уведомлении сразу после скачивания показываем «только что». */
  justNow?: boolean;
  onReveal: (id: string) => Promise<boolean>;
  onOpen: (id: string) => Promise<DesktopDownloadOpenResult>;
}) {
  const [busy, setBusy] = useState(false);
  // Новая оболочка (W15-09) не передаёт абсолютный путь ОС и принимает `entry.id`;
  // старая оболочка без `clearSessionUi` ожидает `entry.path` (мягкая совместимость до обновления).
  const byId = usesDownloadIdProtocol();
  const target = byId ? entry.id : (entry.path ?? '');
  const canAct = entry.success && Boolean(target);
  const sizeLabel = formatDownloadSize(entry.sizeBytes);
  const timeLabel = justNow ? ui.desktop.downloadsJustNow : formatDownloadTime(entry.finishedAtMs);

  async function handleReveal() {
    if (!canAct || busy) return;
    setBusy(true);
    try {
      const opened = await onReveal(target);
      if (!opened) toast.error(ui.desktop.downloadsRevealFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpen() {
    if (!canAct || busy) return;
    setBusy(true);
    try {
      const result = await onOpen(target);
      if (result.status === 'reveal_only') {
        toast.error(ui.desktop.downloadsOpenBlocked);
      } else if (result.status === 'error') {
        toast.error(ui.desktop.downloadsOpenFailed);
      } else if (result.status === 'unavailable') {
        // Старая оболочка без `download_open` — мягкий фолбэк в «Показать в папке».
        const revealed = await onReveal(target);
        if (!revealed) toast.error(ui.desktop.downloadsRevealFailed);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-muted">
      <DownloadFormatBadge fileName={entry.fileName} />
      {canAct ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleOpen()}
          title={`${ui.desktop.downloadsOpenFile}: ${entry.fileName}`}
          className="min-w-0 flex-1 cursor-pointer text-left outline-none focus-visible:underline"
        >
          <FileNameLabel name={entry.fileName} />
          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] leading-tight text-muted-foreground tabular-nums">
            <span>{timeLabel}</span>
            {sizeLabel ? (
              <>
                <span aria-hidden>·</span>
                <span>{sizeLabel}</span>
              </>
            ) : null}
          </div>
        </button>
      ) : (
        <div className="min-w-0 flex-1">
          <FileNameLabel name={entry.fileName} muted={!entry.success} />
          <div
            className={cn(
              'mt-0.5 text-[11px] leading-tight',
              entry.success ? 'font-mono text-muted-foreground tabular-nums' : 'text-destructive',
            )}
          >
            {entry.success ? timeLabel : ui.desktop.downloadFailedShort}
          </div>
        </div>
      )}
      {canAct ? (
        <button
          type="button"
          disabled={busy}
          aria-label={ui.desktop.downloadsShowInFolder}
          title={ui.desktop.downloadsShowInFolder}
          onClick={() => void handleReveal()}
          className="flex size-[1.6rem] shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/30 disabled:opacity-50"
        >
          <Folder className="size-4" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
