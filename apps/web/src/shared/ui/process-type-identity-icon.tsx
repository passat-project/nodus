import { ListTodo, Mail } from 'lucide-react';
import type { ProcessTypeIcon, StageColor } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ProcessTypeGlyph } from '../workflow/process-type-icon.js';
import { stageTone } from './board/stage-tone.js';

/** Плитка-идентичность задачи или письма по типу процесса (#1407, #1408):
 *  тонированный квадрат с глифом типа в тоне цвета процесса (по аналогии
 *  с `ProjectIdentityIcon`). */
export function ProcessTypeIdentityIcon({
  color = 'neutral',
  icon,
  fallback = 'task',
  className,
  iconClassName,
}: {
  color?: StageColor;
  /** Значок типа процесса; без него используется базовый глиф задачи/письма. */
  icon?: ProcessTypeIcon;
  /** Запасной глиф, если тип процесса не передан. */
  fallback?: 'task' | 'letter';
  className?: string;
  /** Размер внутреннего глифа (по умолчанию `size-1/2`). */
  iconClassName?: string;
}) {
  const glyphClass = iconClassName ?? 'size-1/2';
  const FallbackIcon = fallback === 'letter' ? Mail : ListTodo;
  return (
    <span
      aria-hidden
      data-slot="process-type-identity-icon"
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-lg border',
        stageTone[color].chip,
        className,
      )}
    >
      {icon ? (
        <ProcessTypeGlyph icon={icon} className={glyphClass} />
      ) : (
        <FallbackIcon className={glyphClass} strokeWidth={1.75} />
      )}
    </span>
  );
}
