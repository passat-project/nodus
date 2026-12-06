import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Plus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { PanelAction } from '../ui/panel/panel-kit.js';

/**
 * Общие кирпичики фразового конструктора условий и проверок (#865, #1076):
 * метка слева, контролы справа — единая грамматика для маршрутов и действий
 * типа папки без дублирования и межмодульных импортов (I6).
 */
export function PhraseGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3">
      {children}
    </div>
  );
}

/** Строка фразового конструктора: фиксированная колонка подписи + блок контролов. */
export function PhraseRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="flex h-8 items-center text-[13px] text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-col items-start gap-2 *:max-w-full">{children}</div>
    </>
  );
}

/** Элемент выпадающего меню добавления условия или проверки. */
export interface AddMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  /** Пояснение при недоступности пункта. */
  title?: string;
  onSelect: () => void;
}

/** Кнопка «+ Добавить …» с выпадающим меню вариантов правил. */
export function AddRuleMenu({ label, items }: { label: string; items: readonly AddMenuItem[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PanelAction icon={Plus}>{label}</PanelAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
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
