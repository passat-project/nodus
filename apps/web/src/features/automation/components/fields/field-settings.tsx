import type { ReactNode } from 'react';
import type { CustomFieldSettings } from '@nodus/contracts';
import { SystemDictionary, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';

import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { useRegistries } from '../../../../shared/registries/api/registries-api.js';
import { familyModifier, type FieldFamily } from '../../lib/field-type-families.js';

type Settings = Pick<
  CustomFieldSettings,
  'precision' | 'currencyId' | 'registryId' | 'multiple' | 'filterTree'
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
 * «Настройки» типа в окне атрибута (#431, Р1/Р3, #1748): модификатор семейства
 * («Многострочный» у текста, «Несколько значений» у всех 9 списковых и ссылочных
 * типов), точность числа, валюта денег, целевой реестр.
 * «Многострочный» односторонний (выключить у сохранённого нельзя); «Несколько
 * значений» можно выключить обратно, если ни в одной записи нет >1 значения
 * (сервер проверит при сохранении).
 */
export function FieldSettings({
  family,
  settings,
  modifier,
  modifierLocked,
  savedMultiple = false,
  registryLocked = false,
  disabled,
  onSettingsChange,
  onModifierChange,
}: {
  family: FieldFamily;
  settings: Settings;
  modifier: boolean;
  /** Сохранённый атрибут уже многострочный — выключить нельзя. */
  modifierLocked: boolean;
  /** Сохранённый атрибут уже множественный — показываем подсказку про условие сужения. */
  savedMultiple?: boolean;
  /** Целевой реестр атрибута `registry_row` фиксируется при создании (#636). */
  registryLocked?: boolean;
  disabled: boolean;
  onSettingsChange: (next: Settings) => void;
  onModifierChange: (on: boolean) => void;
}) {
  const kind = familyModifier(family);
  if (!kind && family !== 'number' && family !== 'money' && family !== 'registry_row') {
    return null;
  }
  const locked = kind === 'multiline' && modifierLocked;
  const label =
    kind === 'multiline' ? ui.customFields.dialog.multiline : ui.customFields.dialog.multiple;
  const hint = locked
    ? ui.customFields.dialog.oneWayHint
    : kind === 'multiline'
      ? ui.customFields.dialog.multilineHint
      : savedMultiple
        ? ui.customFields.dialog.multipleShrinkHint
        : ui.customFields.dialog.multipleHint;

  return (
    <div className="flex flex-col gap-3">
      {kind ? (
        <SettingRow label={label} hint={hint}>
          <Switch
            checked={modifier}
            disabled={disabled || locked}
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
        onValueChange={(id) => onChange({ ...settings, registryId: id, filterTree: null })}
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

/** Выбор валюты для атрибута «Деньги». */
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
