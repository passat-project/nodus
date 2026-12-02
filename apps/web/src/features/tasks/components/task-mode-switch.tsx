import { Check, ChevronDown } from 'lucide-react';
import { ui, type TaskListMode } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/** Роль уточнения для режима «Все мои» (#438). */
export type MyTaskRole = 'assignee' | 'creator' | 'coexecutor' | 'observer';

const MY_ROLES: readonly MyTaskRole[] = ['assignee', 'creator', 'coexecutor', 'observer'];

/**
 * Единый переключатель режимов раздела «Задачи» (#438):
 * работает одинаково на «Канбане» и в «Списке».
 * - `Мои действия` (по умолчанию) — задачи, где система ждёт моего действия сейчас;
 * - `Все мои ▾` — все задачи с моим участием + компактное меню уточнения роли;
 * - `Все задачи` — все доступные пользователю задачи (отдел, открытые проекты).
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
  const allMineLabel = role
    ? `${ui.tasks.modeAllMine} · ${ui.tasks.myRoles[role]}`
    : ui.tasks.modeAllMine;

  return (
    <div
      role="radiogroup"
      aria-label={ui.tasks.modeMyActionsHint}
      className="flex h-8 shrink-0 items-center rounded-lg bg-muted/40 p-0.5"
    >
      <button
        type="button"
        role="radio"
        aria-checked={mode === 'my_actions'}
        title={ui.tasks.modeMyActionsHint}
        onClick={() => onChangeMode('my_actions')}
        className={cn(
          'flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors',
          mode === 'my_actions'
            ? 'bg-accent font-medium text-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <span className="leading-none pt-px">{ui.tasks.modeMyActions}</span>
      </button>

      <div className="flex items-center">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'all_mine'}
          title={ui.tasks.modeAllMineHint}
          onClick={() => onChangeMode('all_mine')}
          className={cn(
            'flex h-7 items-center rounded-l-md pl-2.5 pr-1 text-[13px] transition-colors',
            mode === 'all_mine'
              ? 'bg-accent font-medium text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <span className="max-w-36 truncate leading-none pt-px">{allMineLabel}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={ui.tasks.roleLabel}
              className={cn(
                'flex h-7 items-center rounded-r-md px-1 transition-colors',
                mode === 'all_mine'
                  ? 'bg-accent text-foreground hover:bg-accent/80'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <ChevronDown className="size-3.5" strokeWidth={1.75} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem
              onSelect={() => {
                onChangeMode('all_mine');
                onChangeRole(undefined);
              }}
            >
              <span className="flex-1">{ui.tasks.modeAllMine}</span>
              {mode === 'all_mine' && !role ? <Check className="size-3.5 text-primary" /> : null}
            </DropdownMenuItem>
            {MY_ROLES.map((item) => (
              <DropdownMenuItem
                key={item}
                onSelect={() => {
                  onChangeMode('all_mine');
                  onChangeRole(item);
                }}
              >
                <span className="flex-1">{ui.tasks.myRoles[item]}</span>
                {mode === 'all_mine' && role === item ? (
                  <Check className="size-3.5 text-primary" />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <button
        type="button"
        role="radio"
        aria-checked={mode === 'all'}
        title={ui.tasks.modeAllHint}
        onClick={() => onChangeMode('all')}
        className={cn(
          'flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors',
          mode === 'all'
            ? 'bg-accent font-medium text-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <span className="leading-none pt-px">{ui.tasks.modeAll}</span>
      </button>
    </div>
  );
}
