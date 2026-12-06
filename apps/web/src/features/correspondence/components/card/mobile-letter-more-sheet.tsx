import { useState } from 'react';
import { MoreHorizontal, Trash2, UserPlus, Zap, type LucideIcon } from 'lucide-react';
import { ui, type WorkflowAction, type WorkflowTransition } from '@nodus/contracts';

import { AdaptiveSheet } from '../../../../shared/ui/adaptive-sheet.js';

export interface MobileLetterMoreSheetProps {
  /** Вторичные переходы маршрута (скрыты на узком баре). */
  visible: readonly WorkflowTransition[];
  /** Действия маршрута. */
  slotActions: readonly WorkflowAction[];
  /** Редкие переходы меню. */
  menu: readonly WorkflowTransition[];
  /** Можно ли приглашать участников в обсуждение. */
  canInvite: boolean;
  /** Можно ли удалить письмо как спам. */
  canDeleteSpam: boolean;
  /** Иконка перехода маршрута. */
  iconOf: (transition: WorkflowTransition) => LucideIcon;
  onSelectTransition: (transition: WorkflowTransition) => void;
  onSelectAction: (action: WorkflowAction) => void;
  onInvite: () => void;
  onDeleteSpam: () => void;
}

const rowCls =
  'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent';

/**
 * Полноширинная мобильная шторка дополнительных действий письма (`< 768px`, #1283):
 * заменяет мелкий десктопный `DropdownMenu` в нижнем баре карточки письма.
 */
export function MobileLetterMoreSheet({
  visible,
  slotActions,
  menu,
  canInvite,
  canDeleteSpam,
  iconOf,
  onSelectTransition,
  onSelectAction,
  onInvite,
  onDeleteSpam,
}: MobileLetterMoreSheetProps) {
  const [open, setOpen] = useState(false);
  const hasAlwaysMenu = menu.length > 0 || canDeleteSpam || canInvite;
  const hasOverflow = visible.length > 0 || slotActions.length > 0;
  if (!hasAlwaysMenu && !hasOverflow) return null;

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={ui.letters.pipeline.more}
        aria-expanded={open}
        title={ui.letters.pipeline.more}
        className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground transition-colors active:bg-accent"
      >
        <MoreHorizontal className="size-5" strokeWidth={1.75} />
      </button>

      <AdaptiveSheet open={open} onOpenChange={setOpen} title={ui.mobile.sheet.letterActionsTitle}>
        <div className="flex flex-col gap-0.5 p-2">
          {visible.map((t) => {
            const Icon = iconOf(t);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => run(() => onSelectTransition(t))}
                className={rowCls}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
              </button>
            );
          })}
          {slotActions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => run(() => onSelectAction(action))}
              className={rowCls}
            >
              <Zap className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate">{action.name}</span>
            </button>
          ))}
          {hasOverflow && hasAlwaysMenu ? <div className="my-1 h-px bg-border" /> : null}
          {menu.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => run(() => onSelectTransition(t))}
              className={rowCls}
            >
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
            </button>
          ))}
          {canInvite ? (
            <button type="button" onClick={() => run(onInvite)} className={rowCls}>
              <UserPlus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.letters.card.invite}</span>
            </button>
          ) : null}
          {canDeleteSpam ? (
            <>
              <div className="my-1 h-px bg-border" />
              <button
                type="button"
                onClick={() => run(onDeleteSpam)}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-danger transition-colors active:bg-accent"
              >
                <Trash2 className="size-4 shrink-0" strokeWidth={1.75} />
                <span>{ui.letters.pipeline.deleteSpam}</span>
              </button>
            </>
          ) : null}
        </div>
      </AdaptiveSheet>
    </>
  );
}
