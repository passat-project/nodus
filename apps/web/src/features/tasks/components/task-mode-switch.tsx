import { Check, ChevronDown, Users } from 'lucide-react';
import { ui, type TaskListMode } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/** Роль уточнения для личных задач (модель Битрикс24, #438). */
export type MyTaskRole = 'assignee' | 'creator' | 'coexecutor' | 'observer';

const MY_ROLES: readonly MyTaskRole[] = ['assignee', 'creator', 'coexecutor', 'observer'];

/**
 * Селект роли личных задач в шапке раздела «Задачи» (#438):
 * работает одинаково на «Канбане» и в «Списке».
 * - `Все мои` (по умолчанию) — все задачи с моим участием + заявки, где прямо
 *   сейчас ждут моего решения (согласование переработок, сбор отметок);
 * - `Делаю` / `Поручил` / `Помогаю` / `Наблюдаю` — привычное сужение по роли.
 *
 * Доступ ко всем доступным задачам («Все доступные») и узкому срезу
 * «Ждут моего решения» живёт в пресетах строки поиска: при активном «Все
 * доступные» выбор любого пункта здесь сбрасывает охват обратно в личный.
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
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-task-role-picker=""
          aria-label={`${ui.tasks.roleLabel}: ${triggerLabel}`}
          title={ui.tasks.modeAllMineHint}
          className={cn(
            'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30',
            isAllAvailable ? 'text-muted-foreground/70' : 'text-foreground',
          )}
        >
          <Users className="size-[0.8rem] shrink-0 text-muted-foreground" aria-hidden />
          <span className="max-w-36 truncate leading-none pt-px">{triggerLabel}</span>
          <ChevronDown className="size-[0.8rem] shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem
          onSelect={() => {
            onChangeMode('all_mine');
            onChangeRole(undefined);
          }}
        >
          <span className="flex-1 leading-none pt-px">{ui.tasks.modeAllMine}</span>
          {!isAllAvailable && !role ? <Check className="size-[0.8rem] text-primary" /> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {MY_ROLES.map((item) => (
          <DropdownMenuItem
            key={item}
            onSelect={() => {
              onChangeMode('all_mine');
              onChangeRole(item);
            }}
          >
            <span className="flex-1 leading-none pt-px">{ui.tasks.myRoles[item]}</span>
            {!isAllAvailable && role === item ? (
              <Check className="size-[0.8rem] text-primary" />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
