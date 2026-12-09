import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { UserRound, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardHead } from '../lib/department-card-stats.js';

/**
 * Строка руководителя карточки (#1287): аватар по центру объединённого блока
 * «ФИО + должность». Имя и должность — до двух строк естественно; если оба
 * влезли в одну, пустой строки между ними нет. Блок центрируется в общей зоне
 * (`--structure-head-min-h`), поэтому у соседних карточек аватарки, статистика
 * и футер стоят на одних линиях.
 *
 * Чип команды — ровно справа от имени: одна строка — на её линии, две строки —
 * по центру между ними. Для этого ширина имени измеряется по самой широкой
 * строке, а не растягивается до края колонки.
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

  // Новое имя — снимаем старую ширину, чтобы мерять на максимальной ширине.
  useLayoutEffect(() => {
    setNameWidth(null);
  }, [name]);

  useLayoutEffect(() => {
    if (nameWidth !== null) return;
    const element = nameRef.current;
    if (!element) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    // jsdom не реализует Range.getClientRects — там ширина не нужна.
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
        <span
          data-structure-field="head"
          style={{ minHeight: 'var(--structure-head-min-h, 0px)' }}
          className="flex min-h-0 min-w-0 flex-col justify-center"
        >
          <span className="flex w-full min-w-0 items-center gap-1.5" title={name}>
            <span
              ref={nameRef}
              data-head-name
              style={{
                width: nameWidth ? `${nameWidth}px` : undefined,
                // 41px чип + 6px зазор: имя занимает всю оставшуюся ширину,
                // и «Руководитель не назначен» влезает в одну строку.
                maxWidth: 'calc(100% - 47px)',
              }}
              className={cn(
                'line-clamp-2 min-w-0 text-balance text-sm',
                head ? 'text-foreground' : 'text-muted-foreground',
              )}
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
          {head?.positionName ? (
            <span
              data-head-position
              className="line-clamp-2 min-w-0 break-words text-label-sm text-muted-foreground"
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
