import type { SVGProps } from 'react';

export interface BotIconProps extends SVGProps<SVGSVGElement> {
  /** Толщина штриха в системе Lucide (по умолчанию 2). */
  strokeWidth?: number | string;
}

/**
 * Оптически откалиброванная SVG-иконка ИИ-ассистента NodusAI (#1283):
 * у штатной `Bot` из Lucide корпус головы занимает лишь 16×12 в сетке 24×24,
 * из-за чего робот выглядит заметно мельче `Mail` (20×16) и `MessageSquare` (20×18).
 * Здесь корпус увеличен до 17×14 (полный охват 21×18) с сохранением стиля и
 * толщины штриха Lucide — одинаково соразмерно в шапке десктопа, нижнем баре
 * телефона и ленте ассистента.
 */
export function BotIcon({ strokeWidth = 2, className, ...props }: BotIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      <path d="M12 7V3H9" />
      <rect width="17" height="14" x="3.5" y="7" rx="2.5" />
      <path d="M1.5 14h2" />
      <path d="M20.5 14h2" />
      <path d="M9 12.5v2" />
      <path d="M15 12.5v2" />
    </svg>
  );
}
