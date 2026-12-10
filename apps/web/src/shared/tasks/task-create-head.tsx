import { Button } from '@nodus/ui/components/button';
import { DialogClose } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { ui } from '@nodus/contracts';
import { X } from 'lucide-react';

import { useIsMobile } from '../lib/use-mobile.js';

/**
 * Верх окна создания задачи (#432, #437):
 * - при обычном режиме — единообразный заголовок поля «Название задачи» сверху
 *   (как у «Тип задачи», «Описание» и всех остальных полей) + строка ввода `h-8`,
 *   крестик закрытия выровнен в правом верхнем углу;
 * - при `hidden: true` (скрытое автоназвание по формуле) — чистый спокойный
 *   заголовок окна (название выбранного типа) той же высоты + крестик;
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
  const closeButton = !isMobile ? (
    <DialogClose asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground"
        aria-label={ui.common.close}
        title={ui.common.close}
        onClick={onClose}
      >
        <X className="size-4" strokeWidth={1.75} />
      </Button>
    </DialogClose>
  ) : null;

  if (hidden) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <h2
          data-task-create-auto-title=""
          className="flex h-8 min-w-0 flex-1 items-center truncate text-base font-semibold text-foreground"
        >
          {typeLabel || ui.taskCreate.title}
        </h2>
        {closeButton}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <NodeLabel label={ui.taskCreate.titlePlaceholder} />
        {closeButton}
      </div>
      <Input
        value={title}
        onChange={(event) => onTitle(event.target.value)}
        aria-label={ui.taskCreate.titlePlaceholder}
        className="h-8 min-w-0"
      />
    </div>
  );
}
