import type { PresenceStatus } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { usePresenceStatus } from './presence-store.js';

/** Калибр компактной точки присутствия в жёстких пикселях (не раздувается от `--ui-scale`, #1225). */
export type PresenceDotSize = 'xs' | 'sm' | 'md';

/** Цвет разделительного кольца-выреза в тон подложки (контраст ≥ 3:1 на любых аватарах). */
export type PresenceDotRing = 'card' | 'background' | 'accent';

/** Размеры и смещения точки под аватары 30 px (`xs`), 35 px (`sm`) и 40–45 px (`md`). */
const SIZE_CLASSES: Record<PresenceDotSize, string> = {
  xs: 'size-[6px] ring-[1.5px] -right-[0.5px] -bottom-[0.5px]',
  sm: 'size-[7px] ring-[1.5px] -right-[0.5px] -bottom-[0.5px]',
  md: 'size-[8px] ring-2 right-0 bottom-0',
};

/** Сопоставление поверхности с токеном цвета разделительного кольца. */
const RING_CLASSES: Record<PresenceDotRing, string> = {
  card: 'ring-card',
  background: 'ring-background',
  accent: 'ring-accent',
};

export interface PresenceDotProps {
  /** Текущий статус присутствия (`offline` — точка не рендерится). */
  status: PresenceStatus;
  /** Калибр под диаметр аватара: `xs` (6 px), `sm` (7 px), `md` (8 px). */
  size?: PresenceDotSize;
  /** Фон под аватаром для выреза-кольца (по умолчанию `card`). */
  ring?: PresenceDotRing;
  /** Если текстовый статус уже показан рядом (шапка чата) — скрываем от скринридера. */
  decorative?: boolean;
}

/**
 * Компактная точка присутствия в правом нижнем углу аватара (#772, #1225):
 * зелёная (`bg-presence-online`) — онлайн, янтарно-оранжевая
 * (`bg-presence-away`) — отошёл; при `offline` не рисуется. Отдельные токены
 * присутствия (#2036) различаются с первого взгляда в размере 6–8 px.
 */
export function PresenceDot({
  status,
  size = 'xs',
  ring = 'card',
  decorative = false,
}: PresenceDotProps) {
  if (status === 'offline') return null;
  const label = status === 'online' ? ui.common.online : ui.common.away;
  return (
    <span
      data-presence={status}
      title={decorative ? undefined : label}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className={cn(
        'pointer-events-none absolute rounded-full',
        SIZE_CLASSES[size],
        RING_CLASSES[ring],
        status === 'online' ? 'bg-presence-online' : 'bg-presence-away',
      )}
    />
  );
}

/** Точка присутствия, подключённая напрямую к живому WS-стору `presence-store` (#1225). */
export function UserPresenceDot({
  userId,
  ...rest
}: Omit<PresenceDotProps, 'status'> & { userId: string | null | undefined }) {
  const status = usePresenceStatus(userId);
  return <PresenceDot status={status} {...rest} />;
}
