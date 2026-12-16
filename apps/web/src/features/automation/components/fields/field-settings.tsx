import type { ReactNode } from 'react';
import type { CustomFieldSettings } from '@nodus/contracts';
import { SystemDictionary, ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';

import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { useRegistries } from '../../../../shared/registries/api/registries-api.js';
import { familyModifier, type FieldFamily } from '../../lib/field-type-families.js';

type Settings = Pick<
  CustomFieldSettings,
  'precision' | 'currencyId' | 'registryId' | 'projectTypeIds'
>;

/** Строка настройки окна: подпись (+ пояснение) слева, контрол справа.
 *  Контрол центрируется по ПЕРВОЙ строке подписи (min-h — line-height
 *  text-sm): тонкий тумблер не прилипает к верхнему краю. */
export function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm">{label}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </div>
      <div className="flex min-h-[22px] shrink-0 items-center">{children}</div>
    </div>
  );
}

/**
 * «Настройки» типа в окне атрибута (#431, Р1/Р3): модификатор семейства
 * («Многострочный» у текста, «Несколько значений» у списка и сотрудника),
 * точность числа, валюта денег. Модификатор у сохранённого атрибута
 * включается в одну сторону (обратно — новым атрибутом): включённый —
 * неактивен, подсказка честная. Нет настроек у типа — секции нет.
 */
export function FieldSettings({
  family,
  settings,
  modifier,
  modifierLocked,
  registryLocked = false,
  disabled,
  onSettingsChange,
  onModifierChange,
}: {
  family: FieldFamily;
  settings: Settings;
  modifier: boolean;
  /** Сохранённый атрибут уже с модификатором — выключить нельзя. */
  modifierLocked: boolean;
  /** Целевой реестр атрибута `registry_row` фиксируется при создании (#636). */
  registryLocked?: boolean;
  disabled: boolean;
  onSettingsChange: (next: Settings) => void;
  onModifierChange: (on: boolean) => void;
}) {
  const kind = familyModifier(family);
  if (
    !kind &&
    family !== 'number' &&
    family !== 'money' &&
    family !== 'registry_row' &&
    family !== 'project'
  ) {
    return null;
  }
  const label =
    kind === 'multiline' ? ui.customFields.dialog.multiline : ui.customFields.dialog.multiple;
  const hint = modifierLocked
    ? ui.customFields.dialog.oneWayHint
    : kind === 'multiline'
      ? ui.customFields.dialog.multilineHint
      : ui.customFields.dialog.multipleHint;

  return (
    <div className="flex flex-col gap-3">
      {kind ? (
        <SettingRow label={label} hint={hint}>
          <Switch
            checked={modifier}
            disabled={disabled || modifierLocked}
            aria-label={label}
            onCheckedChange={onModifierChange}
          />
        </SettingRow>
      ) : null}
      {family === 'number' ? (
        <SettingRow label={ui.customFields.dialog.precision}>
          <Select
            value={String(settings.precision ?? 0)}
            disabled={disabled}
            onValueChange={(value) => onSettingsChange({ ...settings, precision: Number(value) })}
          >
            <SelectTrigger className="w-24" aria-label={ui.customFields.dialog.precision}>
              <SelectValue />
            </SelectTrigger>
            {/* `popper`, а не дефолтный item-aligned: меню встаёт ПОД
                контролом (канон селектов портала), а не уезжает к краю окна. */}
            <SelectContent position="popper" align="end" sideOffset={4}>
              {Array.from({ length: 7 }, (_, value) => (
                <SelectItem key={value} value={String(value)}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      ) : null}
      {family === 'money' ? (
        <CurrencySelect settings={settings} disabled={disabled} onChange={onSettingsChange} />
      ) : null}
      {family === 'registry_row' ? (
        <RegistrySelect
          settings={settings}
          disabled={disabled || registryLocked}
          onChange={onSettingsChange}
        />
      ) : null}
      {family === 'project' ? (
        <ProjectTypesSelect settings={settings} disabled={disabled} onChange={onSettingsChange} />
      ) : null}
    </div>
  );
}

/** Выбор целевого реестра для атрибута «Строка реестра» (#636). */
function RegistrySelect({
  settings,
  disabled,
  onChange,
}: {
  settings: Settings;
  disabled: boolean;
  onChange: (next: Settings) => void;
}) {
  const { data: registries = [] } = useRegistries();
  return (
    <SettingRow label={ui.customFields.dialog.registry} hint={ui.customFields.dialog.registryHint}>
      <Select
        value={settings.registryId ?? ''}
        disabled={disabled || registries.length === 0}
        onValueChange={(id) => onChange({ ...settings, registryId: id })}
      >
        <SelectTrigger className="w-48" aria-label={ui.customFields.dialog.registry}>
          <SelectValue placeholder={ui.customFields.dialog.registryPlaceholder} />
        </SelectTrigger>
        <SelectContent position="popper" align="end" sideOffset={4}>
          {registries.map((reg) => (
            <SelectItem key={reg.id} value={reg.id}>
              {reg.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** Валюта по умолчанию — BYN (первая системного справочника, Р10). */
export function useDefaultCurrencyId(): string | null {
  const { data: currencies = [] } = useDictionaryItems(SystemDictionary.CURRENCY);
  const active = currencies.filter((currency) => currency.isActive);
  return active.find((currency) => currency.name === 'BYN')?.id ?? active[0]?.id ?? null;
}

function CurrencySelect({
  settings,
  disabled,
  onChange,
}: {
  settings: Settings;
  disabled: boolean;
  onChange: (next: Settings) => void;
}) {
  const { data: currencies = [] } = useDictionaryItems(SystemDictionary.CURRENCY);
  const fallback = useDefaultCurrencyId();
  const active = currencies.filter((currency) => currency.isActive);
  const value = settings.currencyId ?? fallback ?? undefined;
  return (
    <SettingRow label={ui.customFields.dialog.currency}>
      <Select
        value={value}
        disabled={disabled || active.length === 0}
        onValueChange={(id) => onChange({ ...settings, currencyId: id })}
      >
        <SelectTrigger className="w-28" aria-label={ui.customFields.dialog.currency}>
          <SelectValue placeholder={ui.customFields.dialog.currency} />
        </SelectTrigger>
        <SelectContent position="popper" align="end" sideOffset={4}>
          {active.map((currency) => (
            <SelectItem key={currency.id} value={currency.id}>
              {currency.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** Выбор разрешённых типов проектов для атрибута «Проект» (#1616). Пусто = все типы. */
function ProjectTypesSelect({
  settings,
  disabled,
  onChange,
}: {
  settings: Settings;
  disabled: boolean;
  onChange: (next: Settings) => void;
}) {
  // Загружаем с архивом, чтобы ранее выбранный и затем архивированный тип можно было снять (#1616).
  const { data: allProjectTypes = [] } = useProjectTypes(true);
  const selected = settings.projectTypeIds ?? [];
  const selectedSet = new Set(selected);
  const projectTypes = allProjectTypes.filter((t) => !t.archivedAt || selectedSet.has(t.id));

  /** Переключает тип проекта в списке разрешённых для выбора. */
  function toggle(typeId: string) {
    const next = selectedSet.has(typeId)
      ? selected.filter((id) => id !== typeId)
      : [...selected, typeId];
    onChange({ ...settings, projectTypeIds: next });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm">{ui.customFields.dialog.projectTypes}</span>
        <span className="text-xs text-muted-foreground">
          {ui.customFields.dialog.projectTypesHint}
        </span>
      </div>
      {projectTypes.length === 0 ? (
        <span className="text-xs text-muted-foreground">
          {ui.customFields.dialog.projectTypesAll}
        </span>
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {projectTypes.map((projectType) => (
            <label
              key={projectType.id}
              className="inline-flex cursor-pointer items-center gap-2 text-sm"
            >
              <Checkbox
                checked={selectedSet.has(projectType.id)}
                disabled={disabled}
                onCheckedChange={() => toggle(projectType.id)}
              />
              <span>{projectType.name}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
