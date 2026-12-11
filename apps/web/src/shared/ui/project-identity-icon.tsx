import { FolderKanban } from 'lucide-react';
import type { ProcessTypeIcon, ProjectColor } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ProcessTypeGlyph } from '../workflow/process-type-icon.js';
import { identityTone } from './identity-tone.js';

/** Плитка-идентичность проекта: тонированный квадрат с глифом типа проекта
 *  в тоне цвета проекта (цвет = идентификатор, а не декор). Размер по месту:
 *  `size-5` в строках таблиц, `size-8` в шапках, `size-10` в списке проектов. */
export function ProjectIdentityIcon({
  color,
  icon,
  className,
  iconClassName,
}: {
  color: ProjectColor;
  /** Значок типа проекта; без него используется базовый глиф проекта. */
  icon?: ProcessTypeIcon;
  className?: string;
  /** Размер внутреннего глифа (по умолчанию `size-3` для компактных таблиц `size-5`). */
  iconClassName?: string;
}) {
  const glyphClass = iconClassName ?? 'size-3';
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md border',
        identityTone[color].tile,
        className,
      )}
    >
      {icon ? (
        <ProcessTypeGlyph icon={icon} className={glyphClass} />
      ) : (
        <FolderKanban className={glyphClass} strokeWidth={2} />
      )}
    </span>
  );
}
