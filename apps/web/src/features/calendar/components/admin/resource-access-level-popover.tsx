import { Check, ChevronDown, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  RESOURCE_ACCESS_ACTIONS,
  describeResourceLevel,
  detectResourceAccessPreset,
  presetToResourceFlags,
  type ResourceAccessAction,
  type ResourceAccessFlags,
  type ResourceAccessPresetId,
} from './resource-type-access-model.js';

/** Проверяет, полностью ли пресет уже покрыт общим доступом «Все сотрудники». */
function isCoveredByEveryone(
  preset: ResourceAccessPresetId,
  inherited: ResourceAccessFlags | undefined,
): boolean {
  if (!inherited) return false;
  const target = presetToResourceFlags(preset);
  return RESOURCE_ACCESS_ACTIONS.every((action) => !target[action] || inherited[action]);
}

/**
 * Поповер выбора уровня доступа к типу ресурса (1:1 с `RegistryAccessLevelPopover`):
 * пресеты сверху + точечные чекбоксы операций с пометкой «у всех» + «Убрать».
 */
export function ResourceAccessLevelPopover({
  flags,
  inheritedFlags,
  isEveryone = false,
  disabled = false,
  ariaLabel,
  onSelectPreset,
  onToggleAction,
  onRemove,
}: {
  flags: ResourceAccessFlags;
  inheritedFlags?: ResourceAccessFlags;
  isEveryone?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onSelectPreset: (preset: ResourceAccessPresetId) => void;
  onToggleAction: (action: ResourceAccessAction, enabled: boolean) => void;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const t = ui.calendar.admin.access;
  const activePreset = detectResourceAccessPreset(flags);
  const label = describeResourceLevel(flags);

  const presets: { id: ResourceAccessPresetId; label: string; hint: string }[] = [
    ...(isEveryone
      ? [{ id: 'none' as const, label: t.presets.none, hint: t.presets.noneHint }]
      : []),
    { id: 'book', label: t.presets.book, hint: t.presets.bookHint },
    { id: 'manage', label: t.presets.manage, hint: t.presets.manageHint },
    { id: 'full', label: t.presets.full, hint: t.presets.fullHint },
  ];

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            'inline-flex h-8 max-w-[14.5rem] shrink-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors outline-none',
            'hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring/40 disabled:opacity-60',
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" className="w-72 p-1.5">
        <div className="flex flex-col gap-0.5">
          {presets.map((option) => {
            const selected = activePreset === option.id;
            const covered = !isEveryone && isCoveredByEveryone(option.id, inheritedFlags);
            return (
              <button
                key={option.id}
                type="button"
                disabled={covered}
                onClick={() => {
                  onSelectPreset(option.id);
                  setOpen(false);
                }}
                className={cn(
                  'flex items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                  covered ? 'cursor-default opacity-50' : 'hover:bg-accent/60',
                  selected && !covered && 'bg-accent/50',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span className="truncate">{option.label}</span>
                    {covered ? (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
                        {t.inheritedFromEveryone}
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {option.hint}
                  </span>
                </span>
                {selected ? (
                  <Check className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={2} />
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="my-1.5 border-t border-border/70" />

        <div className="px-2 pb-1">
          <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
            {t.customPermissionsTitle}
          </p>
          <div className="flex flex-col gap-1">
            {RESOURCE_ACCESS_ACTIONS.map((action) => {
              const inherited = Boolean(inheritedFlags?.[action]);
              const checked = inherited || flags[action];
              return (
                <label
                  key={action}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded px-1 py-0.5 text-xs',
                    inherited
                      ? 'cursor-default text-muted-foreground'
                      : 'cursor-pointer hover:bg-accent/50',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <Checkbox
                      checked={checked}
                      disabled={inherited}
                      onCheckedChange={(value) => onToggleAction(action, Boolean(value))}
                      aria-label={t.actionsShort[action]}
                    />
                    <span>{t.actionsShort[action]}</span>
                  </span>
                  {inherited ? (
                    <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                      {t.inheritedFromEveryone}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </div>

        {onRemove ? (
          <>
            <div className="my-1.5 border-t border-border/70" />
            <button
              type="button"
              onClick={() => {
                onRemove();
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-danger transition-colors hover:bg-danger/10"
            >
              <Trash2 className="size-4 shrink-0" strokeWidth={1.75} />
              <span>{t.removeGrant}</span>
            </button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
