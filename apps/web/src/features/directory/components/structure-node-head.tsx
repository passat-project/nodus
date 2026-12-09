import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { UserRound, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardHead } from '../lib/department-card-stats.js';

/**
 * Строка руководителя карточки (#1287): аватар по центру блока «ФИ +
 * должность», ФИ с чипом команды, должность на всю ширину. Чип встроен сразу
 * после имени: его ширина измеряется по самой широкой строке имени, поэтому
 * при двух строках он стоит по центру между ними и прижат к имени, а не к
 * правому краю карточки. Однострочные значения центрируются в глобально
 * зарезервированных строках (CSS-переменные из `useStructureCardLayout`).
 */
export function StructureNodeHead({
  head,
  teamCount,
}: {
  head: DepartmentCardHead | null;
  teamCount: number;
}) {
  const nameRef = useRef<HTMLSpanElement>(null);
  const [nameWidth, setNameWidth] = useState<number | null>(null);
  const name = head?.name ?? ui.employees.noHead;

  // Новое имя — сначала снимаем старую ширину, чтобы мерять на максимальной
  // доступной ширине, а не на узком следе прошлого имени.
  useLayoutEffect(() => {
    setNameWidth(null);
  }, [name]);

  // Ширина имени — по фактической самой широкой строке, иначе чип при
  // двухстрочном ФИ уезжает к правому краю колонки. Меряем один раз на
  // максимальной ширине; от nameWidth эффект не зависит — иначе сужение
  // заставляло текст переноситься ещё раз (фолбэк «Руководитель не назначен»
  // ломался на две строки).
  useLayoutEffect(() => {
    if (nameWidth !== null) return;
    const element = nameRef.current;
    if (!element) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    // jsdom не реализует Range.getClientRects — в тестах ширина не нужна.
    const rects =
      typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
    const maxWidth = Math.max(0, ...rects.map((rect) => rect.width));
    if (maxWidth <= 0) return;
    setNameWidth(Math.ceil(maxWidth) + 4);
  }, [name, nameWidth]);

  // Шрифт мог догрузиться после первого замера.
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) setNameWidth(null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <span className="mt-2.5 flex items-center gap-2">
      {head ? (
        <PersonAvatar
          name={head.name}
          avatarUrl={head.avatarUrl}
          className="size-[36px] shrink-0"
        />
      ) : (
        <span
          title={ui.employees.noHead}
          className="flex size-[38px] shrink-0 items-center justify-center rounded-full border border-dashed border-border"
        >
          <UserRound className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-h-[var(--structure-head-name-min-h,0px)] min-w-0 items-center">
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <span
              ref={nameRef}
              data-structure-field="head-name"
              className={cn(
                'line-clamp-2 min-w-0 text-balance text-sm',
                head ? 'text-foreground' : 'text-muted-foreground',
              )}
              style={{
                width: nameWidth ? `${nameWidth}px` : undefined,
                maxWidth: 'calc(100% - 50px)',
              }}
              title={name}
            >
              {name}
            </span>
            <CountBadge
              count={teamCount}
              max={null}
              size="xs"
              tone="muted"
              title={ui.employees.teamCount}
              icon={<Users className="size-[0.6rem]" strokeWidth={1.75} aria-hidden />}
              className="shrink-0 rounded-full border border-border px-1.5"
              data-team-count
            />
          </span>
        </span>
        <span className="flex min-h-[var(--structure-position-min-h,0px)] items-center">
          {head?.positionName ? (
            <span
              data-structure-field="position"
              className="line-clamp-2 text-label-sm text-muted-foreground"
              title={head.positionName}
            >
              {head.positionName}
            </span>
          ) : null}
        </span>
      </span>
    </span>
  );
}
