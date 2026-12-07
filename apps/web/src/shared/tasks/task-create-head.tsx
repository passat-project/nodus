import { Button } from '@nodus/ui/components/button';
import { DialogClose } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { ui } from '@nodus/contracts';
import { X } from 'lucide-react';

import { useIsMobile } from '../lib/use-mobile.js';

/**
 * Верх окна создания задачи (#432, вердикт владельца 26.10.2026; #437):
 * - при обычном режиме — строка ввода названия с крестиком-кнопкой по центру;
 * - при `hidden: true` (скрытое автоназвание по формуле) — чистый спокойный
 *   заголовок окна (название выбранного типа) той же высоты `h-9` + крестик,
 *   правый край окна остаётся на той же вертикали;
 * - на телефоне (`< 768px`, #1283) крестик скрыт (закрытие — свайп вниз и системная
 *   кнопка «Назад», как во всех нижних шторках портала).
 */
export function TaskCreateHead({
  title,
  hidden = false,
  typeLabel,
  onTitle,
  onClose,
}: {
  title: string;
  hidden?: boolean;
  typeLabel?: string;
  onTitle: (title: string) => void;
  onClose: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <div className="flex min-w-0 items-center gap-2">
      {hidden ? (
        <h2
          data-task-create-auto-title=""
          className="flex h-9 min-w-0 flex-1 items-center truncate text-base font-semibold text-foreground"
        >
          {typeLabel || ui.taskCreate.title}
        </h2>
      ) : (
        <Input
          value={title}
          onChange={(event) => onTitle(event.target.value)}
          placeholder={ui.taskCreate.titlePlaceholder}
          aria-label={ui.taskCreate.titlePlaceholder}
          className="h-9 min-w-0 flex-1 text-body-lg"
        />
      )}
      {!isMobile ? (
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 text-muted-foreground"
            aria-label={ui.common.close}
            title={ui.common.close}
            onClick={onClose}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </DialogClose>
      ) : null}
    </div>
  );
}
