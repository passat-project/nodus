import type { LucideIcon } from 'lucide-react';
import { Plus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { PanelAction } from '../../../../../shared/ui/panel/panel-kit.js';

/**
 * Фраза конструктора выборки (#1076): метка слева, контролы справа —
 * «Причина … Какие записи … Где … Сколько … Обход» читается сверху вниз как
 * предложение. Метка встаёт по центру ПЕРВОЙ строки контролов (`h-8` —
 * высота триггера), колонка меток одной ширины во всей карточке.
 */
export function PhraseGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3">
      {children}
    </div>
  );
}

export function PhraseRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="flex h-8 items-center text-[13px] text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-col items-start gap-2 *:max-w-full">{children}</div>
    </>
  );
}

export interface AddMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  /** Почему пункт недоступен (подсказка по наведению). */
  title?: string;
  onSelect: () => void;
}

/** Тихое «+ Добавить …» с меню видов — вместо выпадающего списка без
 *  значения (тот читался полем, а не действием). */
export function AddRuleMenu({ label, items }: { label: string; items: readonly AddMenuItem[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PanelAction icon={Plus}>{label}</PanelAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="nokey min-w-48">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <DropdownMenuItem
              key={item.id}
              disabled={item.disabled}
              title={item.title}
              onSelect={item.onSelect}
            >
              {Icon ? <Icon className="size-4" strokeWidth={1.75} /> : null}
              {item.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
