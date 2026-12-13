import type { ComponentProps } from 'react';
import { ui, type ResourceBookingScope } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

const SCOPES: readonly ResourceBookingScope[] = ['this', 'following', 'all'];

/**
 * Кнопка действия над встречей. У повторяющейся встречи она сначала спрашивает, к чему
 * применить действие: только к этой встрече, к этой и последующим или ко всей серии.
 * Молчаливого выбора по умолчанию нет — так нельзя случайно изменить всю серию или,
 * наоборот, поправить один день вместо всех.
 */
export function ScopeButton<Scope extends ResourceBookingScope = ResourceBookingScope>({
  repeating,
  question,
  scopes = SCOPES as readonly Scope[],
  onPick,
  children,
  ...button
}: {
  repeating: boolean;
  /** Вопрос в шапке меню: «Встреча повторяется. Что изменить?» */
  question: string;
  scopes?: readonly Scope[];
  onPick: (scope: Scope) => void;
} & Omit<ComponentProps<typeof Button>, 'onClick' | 'type'>) {
  if (!repeating)
    return (
      <Button type="button" {...button} onClick={() => onPick('this' as Scope)}>
        {children}
      </Button>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" {...button}>
          {children}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56">
        <DropdownMenuLabel>{question}</DropdownMenuLabel>
        {scopes.map((scope) => (
          <DropdownMenuItem key={scope} onSelect={() => onPick(scope)}>
            {ui.calendar.meetings.scope[scope]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
