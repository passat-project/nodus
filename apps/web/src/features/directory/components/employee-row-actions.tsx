import { ArrowRightLeft, MoreHorizontal, UserMinus, UserX } from 'lucide-react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/** Действия строки сотрудника в правой панели (#883). */
export type EmployeeRowAction = 'transfer' | 'remove' | 'deactivate';

/**
 * «⋯» строки сотрудника (#883): перевод в другое подразделение, убирание из
 * текущего и увольнение — без перехода в карточку профиля. Только
 * администратору (`directory.manage`): без права панель кнопку не рендерит.
 *
 * Кнопка занимает место в раскладке всегда (имя и должность не прыгают), но
 * проявляется по ховеру строки, фокусу с клавиатуры и при открытом меню —
 * канон hover-действий: невидимое действие обязано быть достижимо с клавиатуры
 * (WCAG 2.1.1). Скрытая кнопка не ловит случайные клики (`pointer-events-none`).
 *
 * «Убрать» на главной карточке компании скрыт: там подразделения нет (в
 * «Подчинённых» — сотрудники без подразделения или с архивным). «Уволить»
 * себе не показываем — сервер всё равно откажет (`DIRECTORY_SELF_DEACTIVATE`).
 */
export function EmployeeRowActions({
  user,
  isSelf,
  mainCard,
  onAction,
}: {
  user: UserListItem;
  /** Это я — «Уволить» не показываем. */
  isSelf: boolean;
  /** Главная карточка компании — «Убрать из подразделения» не имеет смысла. */
  mainCard: boolean;
  onAction: (action: EmployeeRowAction, user: UserListItem) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={ui.employees.employeeActions}
          title={ui.employees.employeeActions}
          className={cn(
            'mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-opacity',
            'pointer-events-none opacity-0',
            'group-hover/row:pointer-events-auto group-hover/row:opacity-100',
            'group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100',
            'focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:text-foreground',
            'data-[state=open]:pointer-events-auto data-[state=open]:opacity-100',
            'hover:text-foreground',
          )}
        >
          <MoreHorizontal className="size-4" strokeWidth={1.75} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" sideOffset={4} className="w-72">
        <DropdownMenuItem onSelect={() => onAction('transfer', user)}>
          <ArrowRightLeft />
          {ui.employees.transferToDepartment}
        </DropdownMenuItem>
        {mainCard ? null : (
          <DropdownMenuItem onSelect={() => onAction('remove', user)}>
            <UserMinus />
            {ui.employees.removeFromDepartment}
          </DropdownMenuItem>
        )}
        {isSelf ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onAction('deactivate', user)}>
              <UserX />
              {ui.employees.deactivateEmployee}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
