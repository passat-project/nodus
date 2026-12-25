import { Info, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { getCurrentUserId } from '../lib/current-user-id.js';
import { useIsMobile } from '../lib/use-mobile.js';

/** Поле инспектора сущности: дескриптор (иконка + метка + рендер значения).
 *  Системные поля сущности описываются реестром в фиче; кастомные поля
 *  (атрибуты) живут отдельным блоком `CustomFieldsBlock` (#431) в той же
 *  грамматике строки. */
export interface EntityFieldDef {
  key: string;
  icon: ReactNode;
  label: string;
  /** Обязательное поле формы (карточка-письмо до регистрации, редизайн
   *  #56): у метки — звёздочка, пустое значение подсвечивает фича. */
  required?: boolean;
  /** Значок у метки — замок поля (#496). */
  labelAddon?: ReactNode;
  render: () => ReactNode;
}

function readHidden(storageKey: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Видимость полей сущности: скрытые ключи в localStorage (свой ключ на
 *  сущность и на пользователя: nodus-<entity>-fields-v1:<userId>). На общем
 *  компьютере скрытые поля одного сотрудника не применяются другому
 *  (AUD-005); ноги ключа без пользователя больше не читаются. */
export function useFieldVisibility(storageKey: string) {
  const scopedKey = `${storageKey}:${getCurrentUserId() ?? 'anonymous'}`;
  const [hiddenKeys, setHiddenKeys] = useState<string[]>(() => readHidden(scopedKey));

  function toggle(key: string) {
    setHiddenKeys((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      localStorage.setItem(scopedKey, JSON.stringify(next));
      return next;
    });
  }

  return { hiddenKeys, toggle };
}

/** Строка поля: «иконка (lucide 3.5, muted) + моно-метка w-44 / значение»
 *  без табличных рамок, ховер-заливка строки. Значения НЕ сокращаются:
 *  на узкой зоне значение переносится под метку (min-w, вердикт владельца).
 *  Подсказка поля (#431) — title метки и aria-describedby значения (id
 *  скрытого текста даёт вызывающий). `wide` — строка на всю ширину сетки
 *  (многострочный текст, как описание задачи): метка у первой строки.
 *  `stackedBelow` — employee-профиль (#814): явная лестница «метка слева →
 *  метка над значением» на container-пороге 22rem, строка не переносится
 *  `flex-wrap` между ступенями. */
export function FieldRow({
  icon,
  label,
  labelAddon,
  hint,
  hintId,
  wide = false,
  stacked: stackedProp = false,
  stackedBelow = false,
  required = false,
  requiredText,
  children,
}: {
  icon: ReactNode;
  label: string;
  /** Значок у метки — замок закреплённого поля (#496). */
  labelAddon?: ReactNode;
  hint?: string | null;
  hintId?: string;
  wide?: boolean;
  /** Узкая зона (правая панель 320px): метка над значением, а не в колонке
   *  w-44 — иначе метка стоит одна в пустой строке. */
  stacked?: boolean;
  /** Container-порог employee-профиля: < 22rem — явный stacked-режим. */
  stackedBelow?: boolean;
  required?: boolean;
  /** Подпись обязательности словами («обязательно») вместо звёздочки —
   *  форма папки (#556): состояние поля читается, а не угадывается. */
  requiredText?: string;
  children: ReactNode;
}) {
  // Телефон (#1283): метка всегда над значением — длинные значения не режутся.
  const mobile = useIsMobile();
  const stacked = stackedProp || mobile;
  return (
    <div
      className={cn(
        '-mx-2 flex min-w-0 rounded-md px-2 py-2 transition-colors hover:bg-accent/40',
        stacked ? 'flex-col items-stretch gap-1' : 'items-center gap-3',
        !stacked && (stackedBelow ? 'flex-nowrap' : 'flex-wrap'),
        // Узкая панель карточки (порог 21rem контейнера): метка сверху, значение
        // под ней на всю ширину — иначе в диапазоне ~19–21rem значение сжимается
        // до нескольких пикселей и обрезается, оставаясь «вторым столбцом» (#1539).
        !stacked &&
          !stackedBelow &&
          '@max-[21rem]:flex-col @max-[21rem]:items-stretch @max-[21rem]:gap-1',
        stackedBelow && '@max-[22rem]:flex-col @max-[22rem]:items-stretch @max-[22rem]:gap-1',
        wide && 'items-start @min-[55rem]:col-span-2',
      )}
    >
      <span
        className={cn(
          // min-w-0 + shrink: на узкой зоне (колонка данных карточки с отступом
          // под кнопку навигатора) метка ужимается и обрезается многоточием,
          // вместо горизонтальной прокрутки всей колонки (#948).
          'flex min-w-0 shrink items-center gap-2 text-xs font-medium text-muted-foreground',
          stacked ? 'w-full' : 'w-44',
          !stacked && !stackedBelow && '@max-[21rem]:w-full',
          stackedBelow && '@max-[22rem]:w-full',
          wide && 'min-h-7',
        )}
        title={hint ?? undefined}
      >
        <span aria-hidden className="shrink-0 opacity-70">
          {icon}
        </span>
        <span className="truncate">{label}</span>
        {labelAddon}
        {/* Обязательное поле: слово-метка (#556) или тонкая звёздочка в тоне
            действия; прижата к слову (gap-2 метки оставляла бы её «висящей»). */}
        {required && requiredText ? (
          <span className="-ml-1 shrink-0 text-[11px] font-normal text-muted-foreground">
            · {requiredText}
          </span>
        ) : required ? (
          <span aria-hidden className="-ml-1 shrink-0 text-primary">
            *
          </span>
        ) : null}
        {hint ? (
          <Info className="size-3 shrink-0 opacity-50" strokeWidth={1.75} aria-hidden />
        ) : null}
      </span>
      <span
        className={cn(
          'flex min-h-8 max-w-full items-center gap-2 text-sm',
          // Узкая колонка данных (карточка, панель): значение ужимается само,
          // а не распирает колонку и не включает горизонтальную прокрутку
          // (#948, #1895). На нормальной ширине минимум 10rem держит перенос
          // значения под метку, а max-w-full не даёт длинному значению вылезти
          // поверх соседней колонки в 2-колоночной сетке.
          stacked ? 'w-full min-w-0' : 'min-w-[10rem] flex-1',
          !stacked && !stackedBelow && '@max-[21rem]:w-full',
          // Employee-профиль (#814): своя ступень — ниже 22rem stacked, поэтому
          // правило 21rem не срабатывает раньше явного порога.
          stackedBelow ? '@max-[22rem]:w-full @max-[22rem]:min-w-0' : '@max-[21rem]:min-w-0',
          wide && 'items-start',
        )}
        aria-describedby={hint && hintId ? hintId : undefined}
      >
        {children}
      </span>
    </div>
  );
}

/**
 * Инспектор полей сущности (референс ClickUp, грамматика «Инструмента»;
 * общий каркас — потребители: карточка задачи, письмо, паспорт проекта,
 * карточка сотрудника): чистые строки полей из реестра, видимость
 * настраивается кнопкой «+ Поле» с чекбоксами (persist localStorage).
 * Сетка на container queries зоны (@container у родителя): узко — 1 колонка,
 * широко — 2; зазор фикс, блок заполняет ширину панели до 6xl — на широкой
 * зоне длинные значения не режутся при пустых отступах, но и не расползаются
 * на всю сверхширокую панель (#1397).
 */
export function EntityFields({
  defs,
  storageKey,
  className,
  stackBelow,
}: {
  defs: EntityFieldDef[];
  storageKey: string;
  /** Дополнительная раскладка карточки-потребителя (профиль сотрудника:
   *  порог 1↔2 по ширине ЗОНЫ, а не колонки полей, #923). Зазор по умолчанию
   *  (`mt-5`) не меняется: карточки задач/писем живут на нём. */
  className?: string;
  /** Employee-профиль (#814): явная ступень «метка над значением» ниже
   *  22rem контейнера — вместо случайного `flex-wrap` между колонками.
   *  Общие карточки задач/писем/проектов проп не передают. */
  stackBelow?: '22rem';
}) {
  const { hiddenKeys, toggle } = useFieldVisibility(storageKey);
  const visible = defs.filter((d) => !hiddenKeys.includes(d.key));

  // Телефон (#1283): настройка состава полей — админская, только на компьютере.
  const mobile = useIsMobile();
  return (
    <div
      className={cn(
        'mx-auto grid w-full max-w-6xl grid-cols-1 gap-x-12 gap-y-0.5 @min-[55rem]:grid-cols-2',
        className ?? 'mt-5',
      )}
    >
      {visible.map((def) => (
        <FieldRow
          key={def.key}
          icon={def.icon}
          label={def.label}
          labelAddon={def.labelAddon}
          required={def.required}
          stackedBelow={stackBelow === '22rem'}
        >
          {def.render()}
        </FieldRow>
      ))}
      {mobile ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger className="-mx-2 flex items-center gap-2 rounded-md px-2 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground @min-[55rem]:col-span-2">
            <Plus className="size-3.5" strokeWidth={1.75} />
            {ui.common.addField}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {defs.map((def) => (
              <DropdownMenuCheckboxItem
                key={def.key}
                checked={!hiddenKeys.includes(def.key)}
                onCheckedChange={() => toggle(def.key)}
                onSelect={(e) => e.preventDefault()}
              >
                {def.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
