import { Check, ChevronDown, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  ACCESS_ACTION_KEYS,
  describeGrantLevel,
  detectAccessPreset,
  presetToFlags,
  type AccessActionKey,
  type AccessGrantFlags,
  type AccessPresetId,
} from './registry-access-model.js';

interface RegistryAccessLevelPopoverProps {
  /** Текущий эффективный набор прав для отображения на триггере и в списке. */
  flags: AccessGrantFlags;
  /** Права, уже открытые всем сотрудникам (для пометки наследования у субъекта). */
  inheritedFlags?: AccessGrantFlags;
  /** Режим настройки общего доступа (показывает пресет «Нет доступа» и скрывает «Убрать»). */
  isEveryone?: boolean;
  /** Доступная подпись кнопки триггера для скринридеров и тестов. */
  ariaLabel: string;
  /** Выбор быстрого пресета. */
  onSelectPreset: (preset: AccessPresetId) => void;
  /** Точечное переключение одной операции. */
  onToggleAction: (action: AccessActionKey, enabled: boolean) => void;
  /** Полное удаление субъекта из списка особых прав. */
  onRemove?: () => void;
}

/** Описание одного быстрого пресета в меню выбора прав. */
interface PresetOption {
  id: AccessPresetId;
  label: string;
  hint: string;
}

/** Проверяет, полностью ли пресет уже покрыт правами общего доступа «Все сотрудники». */
function isPresetCoveredByInherited(
  preset: AccessPresetId,
  inherited: AccessGrantFlags | undefined,
): boolean {
  if (!inherited) return false;
  const target = presetToFlags(preset);
  return ACCESS_ACTION_KEYS.every((action) => !target[action] || inherited[action]);
}

/**
 * Компактный поповер выбора уровня доступа к реестру (#636):
 * сверху — быстрые понятные пресеты («Только просмотр», «Добавление строк»,
 * «Редактирование», «Полный доступ»), ниже — точечные галочки по отдельным операциям
 * с явной пометкой наследованных прав («у всех»).
 */
export function RegistryAccessLevelPopover({
  flags,
  inheritedFlags,
  isEveryone = false,
  ariaLabel,
  onSelectPreset,
  onToggleAction,
  onRemove,
}: RegistryAccessLevelPopoverProps) {
  const [open, setOpen] = useState(false);
  const t = ui.registries.access;
  const activePreset = detectAccessPreset(flags);
  const label = describeGrantLevel(flags);

  const presets: PresetOption[] = [
    ...(isEveryone
      ? [{ id: 'none' as const, label: t.presets.none, hint: t.presets.noneHint }]
      : []),
    { id: 'view', label: t.presets.view, hint: t.presets.viewHint },
    { id: 'create', label: t.presets.create, hint: t.presets.createHint },
    { id: 'edit', label: t.presets.edit, hint: t.presets.editHint },
    { id: 'full', label: t.presets.full, hint: t.presets.fullHint },
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={cn(
            'inline-flex h-8 max-w-[13.5rem] shrink-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors outline-none',
            'hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring/40',
          )}
        >
          <span className="truncate leading-none pt-px">{label}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" className="w-72 p-1.5">
        <div className="flex flex-col gap-0.5">
          {presets.map((option) => {
            const selected = activePreset === option.id;
            const covered = !isEveryone && isPresetCoveredByInherited(option.id, inheritedFlags);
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
                  <Check className="mt-0.5 size-3.5 shrink-0 text-primary" strokeWidth={2} />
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
            {ACCESS_ACTION_KEYS.map((action) => {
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
                    <span className="leading-none pt-px">{t.actionsShort[action]}</span>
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
              <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="leading-none pt-px">{t.removeGrant}</span>
            </button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
