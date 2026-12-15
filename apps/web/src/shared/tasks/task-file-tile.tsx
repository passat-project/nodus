import { Download, ExternalLink, MoreHorizontal, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Spinner } from '@nodus/ui/components/spinner';
import { cn } from '@nodus/ui/lib/utils';

import { formatBytes } from '../lib/format.js';

/** Разделение имени файла на видимое основание (с серединным усечением) и расширение. */
export interface MiddleTruncatedFilename {
  base: string;
  ext: string;
}

/** Извлекает короткое расширение файла в верхнем регистре для плашки на иконке (например `PDF`, `DOCX`, `DWG`). */
export function extractFileExtensionBadge(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return ui.tasks.files.defaultExtensionBadge;
  const raw = name.slice(dot + 1).trim();
  if (!raw || raw.length > 5 || /\s/.test(raw)) return ui.tasks.files.defaultExtensionBadge;
  return raw.toUpperCase();
}

/**
 * Серединное усечение имени файла (#495): всегда сохраняет начало имени и расширение в конце
 * (например, `4РУ. Реконст…товки` + `.dwg`), чтобы в компактной плитке читались и суть, и формат.
 */
export function formatMiddleFilename(name: string, maxChars: number): MiddleTruncatedFilename {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf('.');
  const hasExt = dot > 0 && dot < trimmed.length - 1 && trimmed.length - dot <= 8;
  const ext = hasExt ? trimmed.slice(dot) : '';
  const stem = hasExt ? trimmed.slice(0, dot) : trimmed;

  if (trimmed.length <= maxChars) {
    return { base: stem, ext };
  }

  const budget = Math.max(6, maxChars - ext.length - 1);
  if (stem.length <= budget) {
    return { base: stem, ext };
  }
  const head = Math.max(4, Math.ceil(budget * 0.62));
  const tail = Math.max(2, budget - head);
  return {
    base: `${stem.slice(0, head)}…${stem.slice(stem.length - tail)}`,
    ext,
  };
}

/** Цвет плашки расширения на SVG-листе документа в канонических токенах Nodus. */
function extensionPillFill(mime: string, badge: string): string {
  if (/pdf/.test(mime) || badge === 'PDF') return 'fill-file-pdf';
  if (/msword|wordprocessingml|rtf/.test(mime) || badge === 'DOC' || badge === 'DOCX') {
    return 'fill-file-doc';
  }
  if (/sheet|excel|csv/.test(mime) || badge === 'XLS' || badge === 'XLSX' || badge === 'CSV') {
    return 'fill-file-sheet';
  }
  if (/zip|rar|7z|tar|gz/.test(mime) || ['ZIP', 'RAR', '7Z'].includes(badge)) {
    return 'fill-file-archive';
  }
  if (/^(image|audio|video)\//.test(mime)) return 'fill-file-media';
  return 'fill-muted-foreground';
}

/**
 * Чистый SVG-листок документа с загнутым уголком и маленькой плашкой расширения чуть правее
 * (по референсу Битрикс24 в токенах Nodus, без лишних обводок и вложенных рамок).
 */
function FileDocumentIcon({
  mime,
  badge,
  compact,
}: {
  mime: string;
  badge: string;
  compact: boolean;
}) {
  const pillFill = extensionPillFill(mime, badge);
  const fontSize = badge.length >= 4 ? 7.2 : 8.2;
  return (
    <svg
      aria-hidden
      viewBox="0 0 42 46"
      className={cn('shrink-0', compact ? 'h-[44px] w-[40px]' : 'h-[50px] w-[46px]')}
    >
      {/* Лист документа со скошенным верхним правым углом */}
      <path
        d="M5 2 H26 L36 12 V42 A2.5 2.5 0 0 1 33.5 44.5 H5 A2.5 2.5 0 0 1 2.5 42 V4.5 A2.5 2.5 0 0 1 5 2 Z"
        className="fill-muted-foreground/18 dark:fill-muted-foreground/24"
      />
      {/* Загнутый верхний правый уголок */}
      <path
        d="M26 2 V10 A2 2 0 0 0 28 12 H36 Z"
        className="fill-muted-foreground/32 dark:fill-muted-foreground/40"
      />
      {/* Компактная плашка расширения чуть правее центра */}
      <rect x="13" y="21" width="27" height="13" rx="2.5" className={pillFill} />
      <text
        x="26.5"
        y="30.2"
        textAnchor="middle"
        fontSize={fontSize}
        fontWeight="700"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
        className="fill-white dark:fill-background"
      >
        {badge}
      </text>
    </svg>
  );
}

/**
 * Единая квадратная плитка файла задачи (#495, канон Nodus «Инструмент»):
 * - один общий контур `border` на всю компактную ячейку (`88×88` в карточке, `72×72` в описании);
 * - по центру — крупный SVG-листок с загнутым уголком и плашкой расширения (или фото-превью ≤10 МБ);
 * - вплотную снизу — компактная подпись с началом имени и неразрывным `.расширением`;
 * - внутри верхнего контура плитки: слева `×` (удалить), справа `⋯` (меню с размером, «Открыть»,
 *   «Скачать», «Удалить» и автором загрузки).
 */
export function TaskFileTile({
  name,
  mime,
  sizeBytes,
  thumbUrl,
  size = 'md',
  status = 'done',
  progress = 0,
  errorText,
  uploadedByName,
  downloadUrl,
  onOpen,
  onRemove,
}: {
  name: string;
  mime: string;
  sizeBytes: number;
  /** URL миниатюры для фото ≤10 МБ (подписанный URL сервера или `ObjectURL` в окне создания). */
  thumbUrl: string | null;
  /** `md` — карточка задачи (`88×88`), `sm` — нижняя полоса поля описания при создании (`72×72`). */
  size?: 'sm' | 'md';
  status?: 'pending' | 'uploading' | 'done' | 'error';
  progress?: number;
  errorText?: string;
  /** Имя загрузившего сотрудника (отображается в подвале меню «⋯» в карточке задачи). */
  uploadedByName?: string | null;
  /** Подписанная ссылка для пункта меню «Скачать». */
  downloadUrl?: string | null;
  /** Клик по плитке или пункту меню «Открыть». */
  onOpen?: () => void;
  /** Кнопка «×» слева сверху и пункт «Удалить» в меню «⋯». */
  onRemove?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const compact = size === 'sm';
  const badge = extractFileExtensionBadge(name);
  const display = formatMiddleFilename(name, compact ? 12 : 20);
  const isUploading = status === 'uploading';
  const isError = status === 'error';
  const hasMenuActions = Boolean(onOpen || downloadUrl || onRemove);

  return (
    <div
      data-slot="task-file-tile"
      data-state={menuOpen ? 'open' : status}
      title={errorText ? `${name} — ${errorText}` : name}
      className={cn(
        'group/tile relative flex shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl border bg-card select-none transition-colors',
        compact ? 'size-[76px] gap-[4px] p-[5px]' : 'size-[96px] gap-[4px] p-[6px]',
        isError
          ? 'border-danger/60 bg-danger/5'
          : menuOpen
            ? 'border-primary ring-1 ring-primary/25'
            : 'border-border hover:border-primary/45',
      )}
    >
      {/* Кликабельная основная поверхность плитки — открывает просмотр файла */}
      {onOpen && !isUploading ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={name}
          className="absolute inset-0 z-0 cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      ) : null}

      {/* Кнопка «×» слева сверху внутри контура плитки */}
      {onRemove && !isUploading ? (
        <button
          type="button"
          aria-label={`${ui.tasks.files.remove}: ${name}`}
          title={ui.tasks.files.remove}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className={cn(
            'absolute top-1 left-1 z-10 flex size-5 items-center justify-center rounded-full border border-border/80 bg-background/95 text-muted-foreground shadow-xs transition-opacity hover:border-danger/50 hover:text-danger',
            menuOpen
              ? 'opacity-100'
              : 'opacity-0 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 [@media(hover:none)]:opacity-100',
          )}
        >
          <X className="size-3" strokeWidth={2} />
        </button>
      ) : null}

      {/* Кнопка «⋯» справа сверху внутри контура плитки + выпадающее меню */}
      {hasMenuActions && !isUploading ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${ui.tasks.files.moreActions}: ${name}`}
              title={ui.tasks.files.moreActions}
              onClick={(event) => event.stopPropagation()}
              className={cn(
                'absolute top-1 right-1 z-10 flex size-5 items-center justify-center rounded-full border border-border/80 bg-background/95 text-muted-foreground shadow-xs transition-opacity hover:border-primary/50 hover:text-foreground',
                menuOpen
                  ? 'border-primary/50 text-foreground opacity-100'
                  : 'opacity-0 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 [@media(hover:none)]:opacity-100',
              )}
            >
              <MoreHorizontal className="size-3" strokeWidth={2} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            sideOffset={4}
            className="w-56"
            onClick={(event) => event.stopPropagation()}
          >
            <DropdownMenuLabel className="flex items-center justify-between gap-2 font-normal text-muted-foreground">
              <span>{ui.tasks.files.fileSizeLabel}:</span>
              <span className="font-mono tabular-nums">{formatBytes(sizeBytes)}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {onOpen ? (
              <DropdownMenuItem
                className="justify-between"
                onSelect={() => {
                  onOpen();
                }}
              >
                <span>{ui.tasks.files.open}</span>
                <ExternalLink className="size-4 text-muted-foreground" strokeWidth={1.75} />
              </DropdownMenuItem>
            ) : null}
            {downloadUrl ? (
              <DropdownMenuItem asChild className="justify-between">
                <a href={downloadUrl} download={name}>
                  <span>{ui.tasks.files.download}</span>
                  <Download className="size-4 text-muted-foreground" strokeWidth={1.75} />
                </a>
              </DropdownMenuItem>
            ) : null}
            {onRemove ? (
              <DropdownMenuItem
                variant="destructive"
                className="justify-between"
                onSelect={() => {
                  onRemove();
                }}
              >
                <span>{ui.tasks.files.removeShort}</span>
                <Trash2 className="size-4" strokeWidth={1.75} />
              </DropdownMenuItem>
            ) : null}
            {uploadedByName ? (
              <>
                <DropdownMenuSeparator />
                <div className="truncate px-2 py-1 text-label-xs text-muted-foreground">
                  {uploadedByName}
                </div>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {/* Единый верхний слот превью одинаковой высоты для фото, документов и спиннера */}
      <div
        className={cn(
          'pointer-events-none flex shrink-0 items-center justify-center',
          compact ? 'size-[44px]' : 'size-[50px]',
        )}
      >
        {isUploading ? (
          <div className="flex flex-col items-center justify-center gap-0.5">
            <Spinner className="size-4" />
            <span className="font-mono text-[10px]/[13px] text-muted-foreground tabular-nums">
              {progress > 0 ? `${progress}%` : '…'}
            </span>
          </div>
        ) : thumbUrl ? (
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-full rounded-lg object-cover"
          />
        ) : (
          <FileDocumentIcon mime={mime} badge={badge} compact={compact} />
        )}
      </div>

      {/* Единый нижний слот подписи одинаковой высоты и кегля для всех типов файлов */}
      <div
        className={cn(
          'pointer-events-none flex w-full shrink-0 items-start justify-center px-0.5 text-center text-[10px]/[13px] font-normal',
          compact ? 'h-[14px]' : 'h-[26px]',
          isError ? 'text-danger' : 'text-foreground',
        )}
      >
        <span className={compact ? 'truncate' : 'line-clamp-2 break-all'}>
          {display.base}
          {display.ext ? (
            <span className="whitespace-nowrap text-muted-foreground">{display.ext}</span>
          ) : null}
        </span>
      </div>
    </div>
  );
}
