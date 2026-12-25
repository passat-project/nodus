import { useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, RotateCcw, Settings2 } from 'lucide-react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { AnimatedPopoverBody } from '../ui/animated-popover-body.js';
import { useViewFields, type FieldDef, type ViewField } from './use-view-fields.js';
import { VIEW_FIELDS_SEARCH_THRESHOLD } from './view-settings.js';

/** Шаг drill-down поповера видимости карточки канбана (#1426). */
type KanbanSettingsStep = 'root' | 'attributes';

/** Разбиение полей карточки канбана на базовые поля и атрибуты выбранного типа. */
export interface KanbanViewFieldSplit {
  /** Системные поля карточки канбана. */
  systemFields: ViewField<FieldDef>[];
  /** Все кастомные атрибуты выбранного типа задач (без фильтра поиска). */
  attributeFields: ViewField<FieldDef>[];
  /** Атрибуты выбранного типа, прошедшие строку поиска. */
  filteredAttributes: ViewField<FieldDef>[];
  /** Число включённых системных полей. */
  enabledSystem: number;
  /** Число включённых атрибутов выбранного типа. */
  enabledAttributes: number;
}

/**
 * Разделяет поля карточки канбана на базовые поля и атрибуты выбранного типа
 * с подсчётом включённых и фильтрацией атрибутов по поисковому запросу (#1426).
 * Чистая функция — тестируется без DOM.
 */
export function splitKanbanViewFields(
  fields: readonly ViewField<FieldDef>[],
  query = '',
): KanbanViewFieldSplit {
  const systemFields: ViewField<FieldDef>[] = [];
  const attributeFields: ViewField<FieldDef>[] = [];
  for (const field of fields) {
    if (field.group === 'attributes') attributeFields.push(field);
    else systemFields.push(field);
  }
  const filteredAttributes = filterWithLayoutFallback(attributeFields, query, (field, needle) =>
    field.label.toLocaleLowerCase('ru').includes(needle),
  );
  return {
    systemFields,
    attributeFields,
    filteredAttributes,
    enabledSystem: systemFields.filter((field) => field.visible).length,
    enabledAttributes: attributeFields.filter((field) => field.visible).length,
  };
}

/**
 * Отдельная компактная панель видимости полей карточки канбана (#1426):
 * — на первом экране только базовые поля карточки без строки поиска и без
 *   простыни чужих кастомных атрибутов;
 * — если выбран конкретный тип задач с привязанными атрибутами, внизу списка
 *   появляется компактный переход «Атрибуты типа ›» на второй экран с плавной
 *   высотой (`AnimatedPopoverBody`) и поиском (только при ≥8 атрибутах);
 * — единая шапка `h-8 text-[13px] font-medium` со слотом `Settings2` ↔ `ArrowLeft`
 *   по канону drill-down поповеров `nodus-ui-style`.
 */
export function KanbanViewSettings({ viewKey, defs }: { viewKey: string; defs: FieldDef[] }) {
  const { fields, toggleField, reset } = useViewFields(viewKey, defs);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<KanbanSettingsStep>('root');
  const [query, setQuery] = useState('');
  const contentRef = useRef<HTMLDivElement | null>(null);

  const { systemFields, attributeFields, filteredAttributes, enabledSystem, enabledAttributes } =
    splitKanbanViewFields(fields, query);
  const hasAttributes = attributeFields.length > 0;
  /** Если выбранный тип сменился на «Все типы» или тип без атрибутов, не держим пустой шаг. */
  const effectiveStep: KanbanSettingsStep = hasAttributes ? step : 'root';
  const showAttributeSearch = attributeFields.length >= VIEW_FIELDS_SEARCH_THRESHOLD;

  /** Удерживает фокус внутри поповера при смене шага drill-down. */
  const focusContent = () => {
    contentRef.current?.focus({ preventScroll: true });
  };

  /** Закрытие/открытие поповера со сбросом шага и строки поиска. */
  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setStep('root');
      setQuery('');
    }
  };

  /** Возврат с шага атрибутов типа на корневой экран базовых полей. */
  const returnToRoot = () => {
    setStep('root');
    setQuery('');
    focusContent();
  };

  const headerTitle =
    effectiveStep === 'attributes' ? ui.common.viewTypeAttributes : ui.common.viewCardFields;
  const headerCounter =
    effectiveStep === 'attributes'
      ? `${enabledAttributes}/${attributeFields.length}`
      : `${enabledSystem}/${systemFields.length}`;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={ui.common.viewSettings}
          className="text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Settings2 />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        tabIndex={-1}
        align="end"
        onEscapeKeyDown={(event) => {
          if (effectiveStep !== 'root') {
            event.preventDefault();
            returnToRoot();
          }
        }}
        className="w-[min(280px,calc(100vw-1.5rem))] rounded-[14px] p-1.5 focus:outline-none"
      >
        {/* Единая шапка drill-down поповера: фиксированный слот иконки `Δx = 0px`. */}
        <div className="mb-1 border-b border-border/50 pb-1">
          <div className="relative flex h-8 items-center justify-between gap-2">
            {effectiveStep !== 'root' ? (
              <button
                type="button"
                onClick={returnToRoot}
                aria-label={ui.common.back}
                className="absolute inset-0 cursor-pointer rounded-lg transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            ) : null}
            <div className="pointer-events-none relative flex min-w-0 items-center gap-2 px-2 text-[13px] font-medium text-foreground">
              <span className="relative inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                <Settings2
                  aria-hidden
                  className={cn(
                    'absolute size-[0.8rem] transition-opacity duration-150',
                    effectiveStep === 'root' ? 'opacity-100' : 'opacity-0',
                  )}
                />
                <ArrowLeft
                  aria-hidden
                  className={cn(
                    'absolute size-[0.8rem] transition-opacity duration-150',
                    effectiveStep !== 'root' ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </span>
              <span className="whitespace-nowrap">{headerTitle}</span>
            </div>
            <span
              className="pointer-events-none relative shrink-0 px-2 font-mono text-label-xs text-muted-foreground tabular-nums optical-center"
              title={`${effectiveStep === 'attributes' ? enabledAttributes : enabledSystem} ${ui.formulas.views.count}`}
            >
              {headerCounter}
            </span>
          </div>
        </div>

        <AnimatedPopoverBody viewKey={effectiveStep}>
          {effectiveStep === 'root' ? (
            <div
              className="flex flex-col gap-0.5"
              role="menu"
              aria-label={ui.common.viewCardFields}
            >
              <div className="flex max-h-[min(20rem,calc(100vh-12rem))] flex-col gap-0.5 overflow-x-hidden overflow-y-auto">
                {systemFields.map((field) => (
                  <button
                    key={field.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={field.visible}
                    disabled={field.locked}
                    onClick={() => toggleField(field.id, !field.visible)}
                    className="flex h-[1.6rem] w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
                  >
                    <span className="whitespace-nowrap">{field.label}</span>
                    <Check
                      aria-hidden
                      className={cn(
                        'size-[0.8rem] shrink-0 text-primary transition-opacity',
                        field.visible ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                  </button>
                ))}
              </div>

              {hasAttributes ? (
                <>
                  <div className="my-1 h-px bg-border/50" />
                  <button
                    type="button"
                    onClick={() => {
                      setStep('attributes');
                      focusContent();
                    }}
                    className="flex h-[1.6rem] w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span className="whitespace-nowrap">{ui.common.viewTypeAttributes}</span>
                    <span
                      className={cn(
                        'ml-auto flex shrink-0 items-center gap-1 font-mono text-label-xs tabular-nums',
                        enabledAttributes > 0
                          ? 'font-medium text-primary'
                          : 'text-muted-foreground',
                      )}
                    >
                      <span>
                        {enabledAttributes}/{attributeFields.length}
                      </span>
                      <ChevronRight
                        aria-hidden
                        className="size-[0.8rem] text-muted-foreground opacity-70"
                      />
                    </span>
                  </button>
                </>
              ) : null}

              <div className="my-1 h-px bg-border/50" />
              <button
                type="button"
                onClick={reset}
                className="flex h-[1.6rem] w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <RotateCcw aria-hidden className="size-[0.8rem] shrink-0" />
                <span className="whitespace-nowrap">{ui.common.resetView}</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {showAttributeSearch ? (
                <div className="px-0.5 pt-0.5">
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={ui.common.searchPlaceholder}
                    aria-label={ui.common.searchPlaceholder}
                    className="h-8 text-[13px]"
                  />
                </div>
              ) : null}
              <div
                className="flex max-h-[16rem] flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
                role="menu"
                aria-label={ui.common.viewTypeAttributes}
              >
                {filteredAttributes.length === 0 ? (
                  <div className="px-2 py-2 text-body-xs text-muted-foreground">
                    {ui.filters.notFound}
                  </div>
                ) : (
                  filteredAttributes.map((field) => (
                    <button
                      key={field.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={field.visible}
                      disabled={field.locked}
                      onClick={() => toggleField(field.id, !field.visible)}
                      className="flex h-[1.6rem] w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
                    >
                      <span className="min-w-0 truncate" title={field.label}>
                        {field.label}
                      </span>
                      <Check
                        aria-hidden
                        className={cn(
                          'size-[0.8rem] shrink-0 text-primary transition-opacity',
                          field.visible ? 'opacity-100' : 'opacity-0',
                        )}
                      />
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </AnimatedPopoverBody>
      </PopoverContent>
    </Popover>
  );
}
