import { useState } from 'react';
import { Check, ChevronDown, User, Users } from 'lucide-react';
import { ui, type TaskListMode, type TaskRoleBuckets } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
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
  byRole,
  onChangeMode,
  onChangeRole,
}: {
  mode: TaskListMode;
  role?: MyTaskRole;
  /** Раздельные 4-уровневые счётчики по ролям («Делаю» / «Поручил» / «Помогаю» / «Наблюдаю», #1416). */
  byRole?: TaskRoleBuckets;
  onChangeMode: (next: TaskListMode) => void;
  onChangeRole: (next: MyTaskRole | undefined) => void;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const isAllAvailable = mode === 'all';
  const isMyActions = mode === 'my_actions';
  const triggerLabel = isAllAvailable
    ? ui.tasks.scopeAll
    : isMyActions
      ? ui.tasks.presetMyActions
      : role
        ? ui.tasks.myRoles[role]
        : ui.tasks.modeAllMine;

  const selectRole = (nextRole: MyTaskRole | undefined) => {
    onChangeMode('all_mine');
    onChangeRole(nextRole);
    setOpen(false);
  };

  /** Переключает охват на «Требует действия» (задачи, где сейчас ход пользователя, без счётчика в шапке, #2028). */
  const selectMyActions = () => {
    onChangeMode('my_actions');
    onChangeRole(undefined);
    setOpen(false);
  };

  /** Переключает охват на «Все доступные» без сброса текущего фильтра (#1962). */
  const selectAllAvailable = () => {
    onChangeMode('all');
    onChangeRole(undefined);
    setOpen(false);
  };

  const hasSpecificRole = !isAllAvailable && !isMyActions && Boolean(role);

  if (isMobile) {
    return (
      <>
        <button
          type="button"
          data-task-role-picker=""
          aria-label={`${ui.tasks.roleLabel}: ${triggerLabel}`}
          aria-expanded={open}
          title={isAllAvailable ? ui.tasks.scopeAll : ui.tasks.modeAllMineHint}
          onClick={() => setOpen(true)}
          className={cn(
            'flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium whitespace-nowrap transition-colors',
            hasSpecificRole || isAllAvailable
              ? 'border-primary/40 bg-primary/10 text-primary'
              : 'border-input bg-card text-foreground active:bg-accent',
          )}
        >
          <span className="leading-none pt-px">{triggerLabel}</span>
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-150',
              open && 'rotate-180',
            )}
            strokeWidth={1.75}
            aria-hidden
          />
        </button>
        <AdaptiveSheet open={open} onOpenChange={setOpen} title={ui.mobile.sheet.taskRoleTitle}>
          <div className="flex flex-col gap-0.5 p-2">
            <button
              type="button"
              role="option"
              aria-selected={!isAllAvailable && !isMyActions && !role}
              onClick={() => selectRole(undefined)}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                !isAllAvailable && !isMyActions && !role
                  ? 'bg-accent/55 font-medium text-foreground'
                  : 'text-foreground',
              )}
            >
              <span className="flex-1">{ui.tasks.modeAllMine}</span>
              {!isAllAvailable && !isMyActions && !role ? (
                <Check className="size-4 shrink-0 text-primary" />
              ) : null}
            </button>
            <button
              type="button"
              role="option"
              aria-selected={isMyActions}
              onClick={selectMyActions}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                isMyActions ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
              )}
            >
              <span className="flex-1">{ui.tasks.presetMyActions}</span>
              {isMyActions ? <Check className="size-4 shrink-0 text-primary" /> : null}
            </button>
            {MY_ROLES.map((item) => {
              const active = !isAllAvailable && !isMyActions && role === item;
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
                  {hasAnyUnread(byRole?.[item]) ? (
                    <PriorityCountBadge unread={byRole?.[item]} size="xs" />
                  ) : null}
                  {active ? <Check className="size-4 shrink-0 text-primary" /> : null}
                </button>
              );
            })}
            <div className="my-1 border-t border-border/60" />
            <button
              type="button"
              role="option"
              aria-selected={isAllAvailable}
              onClick={selectAllAvailable}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                isAllAvailable ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
              )}
            >
              <span className="flex-1">{ui.tasks.scopeAll}</span>
              {isAllAvailable ? <Check className="size-4 shrink-0 text-primary" /> : null}
            </button>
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
      aria-expanded={open}
      title={isAllAvailable ? ui.tasks.scopeAll : ui.tasks.modeAllMineHint}
      className={cn(
        'flex h-8 min-w-[6.5rem] shrink-0 items-center justify-between gap-2 rounded-lg border border-input px-2.5 text-sm whitespace-nowrap transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 @max-[540px]/header:min-w-0 @max-[540px]/header:gap-1 @max-[540px]/header:px-2',
        isAllAvailable ? 'border-primary/40 bg-primary/8 text-primary' : 'text-foreground',
      )}
    >
      {/* Минимальная ширина `min-w-[6.5rem]` (130px) расширяется под «Все доступные» без обрезки;
          на планшетной ширине `<540px` рабочей зоны сжимается до иконки с тултипом (#1416, #1661, #1962). */}
      {isAllAvailable ? (
        <Users className="hidden size-[0.8rem] shrink-0 @max-[540px]/header:block" aria-hidden />
      ) : (
        <User className="hidden size-[0.8rem] shrink-0 @max-[540px]/header:block" aria-hidden />
      )}
      <span className="optical-center text-left @max-[540px]/header:hidden">{triggerLabel}</span>
      <ChevronDown
        className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        strokeWidth={1.75}
        aria-hidden
      />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={8}
        className="min-w-(--radix-popover-trigger-width) w-max p-1"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <button
          type="button"
          role="option"
          aria-selected={!isAllAvailable && !isMyActions && !role}
          onClick={() => selectRole(undefined)}
          className={cn(
            'flex h-[1.6rem] w-full items-center gap-1.5 rounded-md px-2 text-left text-sm whitespace-nowrap transition-colors hover:bg-accent/60',
            !isAllAvailable && !isMyActions && !role
              ? 'bg-accent/50 font-medium text-foreground'
              : 'text-foreground/90',
          )}
        >
          <span className="flex-1 optical-center">{ui.tasks.modeAllMine}</span>
        </button>
        <button
          type="button"
          role="option"
          aria-selected={isMyActions}
          onClick={selectMyActions}
          className={cn(
            'flex h-[1.6rem] w-full items-center gap-1.5 rounded-md px-2 text-left text-sm whitespace-nowrap transition-colors hover:bg-accent/60',
            isMyActions ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
          )}
        >
          <span className="flex-1 optical-center">{ui.tasks.presetMyActions}</span>
        </button>
        {MY_ROLES.map((item) => {
          const active = !isAllAvailable && !isMyActions && role === item;
          return (
            <button
              key={item}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => selectRole(item)}
              className={cn(
                'flex h-[1.6rem] w-full items-center gap-1.5 rounded-md px-2 text-left text-sm whitespace-nowrap transition-colors hover:bg-accent/60',
                active ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
              )}
            >
              <span className="flex-1 optical-center">{ui.tasks.myRoles[item]}</span>
              {hasAnyUnread(byRole?.[item]) ? (
                <PriorityCountBadge unread={byRole?.[item]} size="xs" />
              ) : null}
            </button>
          );
        })}
        <div className="my-1 border-t border-border/60" />
        <button
          type="button"
          role="option"
          aria-selected={isAllAvailable}
          onClick={selectAllAvailable}
          className={cn(
            'flex h-[1.6rem] w-full items-center gap-1.5 rounded-md px-2 text-left text-sm whitespace-nowrap transition-colors hover:bg-accent/60',
            isAllAvailable ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
          )}
        >
          <span className="flex-1 optical-center">{ui.tasks.scopeAll}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
}
