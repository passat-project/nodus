import { Check, ChevronDown } from 'lucide-react';
import { ui, type TaskListMode } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/** Роль уточнения для личных задач (модель Битрикс24, #438). */
export type MyTaskRole = 'assignee' | 'creator' | 'coexecutor' | 'observer';

const MY_ROLES: readonly MyTaskRole[] = ['assignee', 'creator', 'coexecutor', 'observer'];

/**
 * Переключатель роли личных задач в шапке раздела «Задачи» (#438):
 * работает одинаково на «Канбане» и в «Списке».
 * - `Все мои` (по умолчанию) — все задачи с моим участием + заявки, где прямо
 *   сейчас ждут моего решения (согласование переработок, сбор отметок);
 * - `Делаю` / `Поручил` / `Помогаю` / `Наблюдаю` — привычное сужение по роли.
 */
export function TaskModeSwitch({
  mode,
  role,
  onChangeMode,
  onChangeRole,
}: {
  mode: TaskListMode;
  role?: MyTaskRole;
  onChangeMode: (next: TaskListMode) => void;
  onChangeRole: (next: MyTaskRole | undefined) => void;
}) {
  const isAllAvailable = mode === 'all';
  const triggerLabel = !isAllAvailable && role ? ui.tasks.myRoles[role] : ui.tasks.modeAllMine;

  return (
    <div className="flex h-8 shrink-0 items-center rounded-lg bg-muted/40 p-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-task-role-picker=""
            aria-label={`${ui.tasks.roleLabel}: ${triggerLabel}`}
            title={ui.tasks.modeAllMineHint}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors',
              isAllAvailable
                ? 'text-muted-foreground hover:text-foreground'
                : 'bg-accent font-medium text-foreground hover:bg-accent/80',
            )}
          >
            {/* Резерв ширины по самой длинной подписи («Наблюдаю»), чтобы кнопка
                и выпадающее меню не меняли ширину при смене роли и без лишнего запаса. */}
            <span className="grid text-left">
              <span
                aria-hidden
                className="invisible col-start-1 row-start-1 font-medium leading-none pt-px"
              >
                {ui.tasks.myRoles.observer}
              </span>
              <span className="col-start-1 row-start-1 truncate leading-none pt-px">
                {triggerLabel}
              </span>
            </span>
            <ChevronDown className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="min-w-(--radix-dropdown-menu-trigger-width) w-auto rounded-lg p-1"
        >
          <DropdownMenuItem
            className={cn(
              'h-7 gap-1.5 rounded-md px-1.5 text-[13px]',
              !isAllAvailable && !role && 'bg-accent/55 font-medium',
            )}
            onSelect={() => {
              onChangeMode('all_mine');
              onChangeRole(undefined);
            }}
          >
            <span className="flex-1 whitespace-nowrap leading-none pt-px">
              {ui.tasks.modeAllMine}
            </span>
            <span className="flex size-[0.8rem] shrink-0 items-center justify-center">
              {!isAllAvailable && !role ? <Check className="size-[0.8rem] text-primary" /> : null}
            </span>
          </DropdownMenuItem>
          {MY_ROLES.map((item) => {
            const active = !isAllAvailable && role === item;
            return (
              <DropdownMenuItem
                key={item}
                className={cn(
                  'h-7 gap-1.5 rounded-md px-1.5 text-[13px]',
                  active && 'bg-accent/55 font-medium',
                )}
                onSelect={() => {
                  onChangeMode('all_mine');
                  onChangeRole(item);
                }}
              >
                <span className="flex-1 whitespace-nowrap leading-none pt-px">
                  {ui.tasks.myRoles[item]}
                </span>
                <span className="flex size-[0.8rem] shrink-0 items-center justify-center">
                  {active ? <Check className="size-[0.8rem] text-primary" /> : null}
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
