import { Download, File } from 'lucide-react';
import { useState } from 'react';
import { fileExtension, ui, type DownloadEntry } from '@nodus/contracts';
import { toast } from 'sonner';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { useDownloadsRegistry } from '../../shared/desktop/use-downloads-registry.js';
import { formatListTimestamp } from '../../shared/lib/format.js';

/** Ровно тот же калибр и ховер, что у PanelIconButton панели (там компонент
 *  локальный — свой триггер с той же геометрией, без цикла импортов).
 *  Нативная button вместо shadcn-Button: у ghost/icon-sm своя геометрия —
 *  ховер выпадал из общего ритма правого кластера (вердикт владельца 25.11). */
const PANEL_BUTTON_CLASS =
  'relative flex size-[1.8rem] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';

/**
 * Кнопка «Загрузки» панели оболочки (эпик #1038): поповер с реестром
 * загрузок — последние наверх, у успешных кнопка «Показать в папке» (мост,
 * гвард каталога в Rust), у неуспешных — бейдж «Не удалось скачать».
 * Пусто (или старая оболочка без команды реестра) — «Пока ничего не
 * скачивали»: показываем только после ответа моста, без вспышки пустоты.
 * Список — с ВИДИМОЙ полосой прокрутки (вердикт владельца 27.11.2026):
 * реестр помнит до сотни записей, спрятанная полоса читалась как «список
 * оборван», поэтому `data-no-scrollbar` здесь не ставим (#1071).
 */
export function DownloadsPopoverButton() {
  const { entries, ready, reveal } = useDownloadsRegistry();
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ui.desktop.panelDownloads}
          title={ui.desktop.panelDownloads}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={PANEL_BUTTON_CLASS}
        >
          <Download className="size-4" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <div className="flex flex-col gap-2">
          <div className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
            {ui.desktop.downloadsTitle}
          </div>
          {entries.length > 0 ? (
            <div className="flex max-h-80 flex-col overflow-y-auto" data-downloads-scroll>
              {entries.map((entry) => (
                <DownloadRow key={entry.id} entry={entry} onReveal={() => reveal(entry.path)} />
              ))}
            </div>
          ) : ready ? (
            <div className="py-3 text-center text-sm text-muted-foreground">
              {ui.desktop.downloadsEmpty}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Строка реестра: плашка формата в начале, имя файла (сверхдлинное —
 *  truncate с тултипом) и время завершения (моно — данные, мельче — вердикт
 *  владельца 27.11.2026) колонкой, итог загрузки — справа по центру высоты
 *  строки (#1071); высота строки прежняя — линия времени держит высоту
 *  кнопки (h-6). Разделители — ровная hairline между строками (вердикт
 *  27.11.2026: «только ровные линии»), у последней строки линии нет.
 *  «Показать в папке» отдаёт результат моста: файл пропал (удалили/
 *  переместили) — тост с причиной, а не молчаливое ничто (вердикт 27.11). */
function DownloadRow({
  entry,
  onReveal,
}: {
  entry: DownloadEntry;
  onReveal: () => Promise<boolean>;
}) {
  const [revealing, setRevealing] = useState(false);
  async function handleReveal() {
    if (revealing) return;
    setRevealing(true);
    const opened = await onReveal();
    setRevealing(false);
    if (!opened) toast.error(ui.desktop.downloadsRevealFailed);
  }
  return (
    <div className="flex items-center gap-2 border-b border-border px-2 py-1.5 last:border-b-0">
      <FormatBadge fileName={entry.fileName} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-foreground" title={entry.fileName}>
          {entry.fileName}
        </div>
        <div className="mt-1 flex h-6 items-center font-mono text-[10px] tabular-nums text-muted-foreground">
          {formatListTimestamp(new Date(entry.finishedAtMs).toISOString())}
        </div>
      </div>
      {entry.success && entry.path ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 px-2 text-xs"
          disabled={revealing}
          onClick={() => void handleReveal()}
        >
          {ui.desktop.downloadsShowInFolder}
        </Button>
      ) : !entry.success ? (
        <Badge variant="destructive" className="shrink-0">
          {ui.desktop.downloadFailedShort}
        </Badge>
      ) : null}
    </div>
  );
}

/** Плашка формата (вердикт владельца 27.11.2026): один размер у всех —
 *  квадрат 28px, расширение по центру; длинное расширение (NWC_, STEP) не
 *  растягивает плашку и не сдвигает имя. Без расширения — глиф файла. */
function FormatBadge({ fileName }: { fileName: string }) {
  const extension = fileExtension(fileName);
  return (
    <span
      aria-hidden
      className="flex size-[1.4rem] shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-[9px] font-semibold tracking-tight text-muted-foreground optical-center uppercase"
    >
      {extension ? extension.slice(0, 4) : <File className="size-[0.7rem]" strokeWidth={1.75} />}
    </span>
  );
}
