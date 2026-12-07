import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { ui, type TaskListMode } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';

/** Роль уточнения для личных задач (модель Битрикс24, #438). */
export type MyTaskRole = 'assignee' | 'creator' | 'coexecutor' | 'observer';

const MY_ROLES: readonly MyTaskRole[] = ['assignee', 'creator', 'coexecutor', 'observer'];

/**
 * Переключатель роли личных задач в шапке раздела «Задачи» (#438):
 * работает одинаково на «Канбане» и в «Списке». На мобильном (`< 768px`)
 * открывает полноширинную шторку снизу экрана (`AdaptiveSheet`, #1283).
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
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const isAllAvailable = mode === 'all';
  const triggerLabel = !isAllAvailable && role ? ui.tasks.myRoles[role] : ui.tasks.modeAllMine;

  const selectRole = (nextRole: MyTaskRole | undefined) => {
    onChangeMode('all_mine');
    onChangeRole(nextRole);
    setSheetOpen(false);
  };

  const hasSpecificRole = !isAllAvailable && Boolean(role);

  if (isMobile) {
    return (
      <>
        <button
          type="button"
          data-task-role-picker=""
          aria-label={`${ui.tasks.roleLabel}: ${triggerLabel}`}
          aria-expanded={sheetOpen}
          title={ui.tasks.modeAllMineHint}
          onClick={() => setSheetOpen(true)}
          className={cn(
            'flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium whitespace-nowrap transition-colors',
            hasSpecificRole
              ? 'border-primary/40 bg-primary/10 text-primary'
              : 'border-input bg-card text-foreground active:bg-accent',
          )}
        >
          <span className="leading-none pt-px">{triggerLabel}</span>
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-150',
              sheetOpen && 'rotate-180',
            )}
            strokeWidth={1.75}
            aria-hidden
          />
        </button>
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.sheet.taskRoleTitle}
        >
          <div className="flex flex-col gap-0.5 p-2">
            <button
              type="button"
              role="option"
              aria-selected={!isAllAvailable && !role}
              onClick={() => selectRole(undefined)}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                !isAllAvailable && !role
                  ? 'bg-accent/55 font-medium text-foreground'
                  : 'text-foreground',
              )}
            >
              <span className="flex-1">{ui.tasks.modeAllMine}</span>
              {!isAllAvailable && !role ? <Check className="size-4 shrink-0 text-primary" /> : null}
            </button>
            {MY_ROLES.map((item) => {
              const active = !isAllAvailable && role === item;
              return (
                <button
                  key={item}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => selectRole(item)}
                  className={cn(
                    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                    active ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
                  )}
                >
                  <span className="flex-1">{ui.tasks.myRoles[item]}</span>
                  {active ? <Check className="size-4 shrink-0 text-primary" /> : null}
                </button>
              );
            })}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  const triggerButton = (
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
        <span className="col-start-1 row-start-1 truncate leading-none pt-px">{triggerLabel}</span>
      </span>
      <ChevronDown className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
    </button>
  );

  return (
    <div className="flex h-8 shrink-0 items-center rounded-lg bg-muted/40 p-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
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
            onSelect={() => selectRole(undefined)}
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
                onSelect={() => selectRole(item)}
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
