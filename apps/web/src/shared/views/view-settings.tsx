import { useState } from 'react';
import { Pin, Settings2 } from 'lucide-react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import {
  useViewFields,
  type FieldDef,
  type FieldGroup,
  type ViewField,
} from './use-view-fields.js';

/** С какого размера реестра показываем поиск по названию: короткий список
 *  читается глазами, длинный (атрибутов до 1000) — только поиском. */
export const VIEW_FIELDS_SEARCH_THRESHOLD = 8;

/** Группа полей в шестерёнке вида: системные поля модуля и атрибуты (#632).
 *  `enabled` — сколько полей группы включено (счётчик у заголовка). */
export interface ViewFieldGroup {
  id: FieldGroup;
  title: string;
  fields: ViewField<FieldDef>[];
  enabled: number;
}

/**
 * Группы шестерёнки вида (#632): «Отображаемые поля» (реестр модуля) и
 * «Атрибуты» (колонки/блоки из реестра атрибутов) — с поиском по названию.
 * Пустая группа не рисуется: реестр без атрибутов не показывает заголовок
 * «Атрибуты»; поиск без совпадений — «Ничего не найдено» у вызывающего.
 * Чистая функция — тестируется без DOM.
 */
export function groupViewFields(
  fields: readonly ViewField<FieldDef>[],
  query = '',
): ViewFieldGroup[] {
  const matched = filterWithLayoutFallback(fields, query, (field, needle) =>
    field.label.toLocaleLowerCase('ru').includes(needle),
  );
  const groups: { id: FieldGroup; title: string; fields: ViewField<FieldDef>[] }[] = [
    {
      id: 'system',
      title: ui.common.viewFields,
      fields: matched.filter((field) => field.group !== 'attributes'),
    },
    {
      id: 'attributes',
      title: ui.formulas.views.group,
      fields: matched.filter((field) => field.group === 'attributes'),
    },
  ];
  return groups
    .filter((group) => group.fields.length > 0)
    .map((group) => ({
      ...group,
      enabled: group.fields.filter((field) => field.visible).length,
    }));
}

/**
 * Шестерёнка представления (единая для всех модулей): выбор отображаемых
 * полей из реестра модуля, закрепление конкретных колонок слева (булавки
 * в строках полей), перенос текста, отдельный сброс ширин и полный сброс
 * к дефолту (#1836). Ширина колонок регулируется ручкой на границе хедера
 * таблицы (`ColumnResizer`).
 *
 * Атрибуты (#632) — отдельная группа с поиском: реестр портала длинный,
 * атрибуты по умолчанию скрыты (список вида не раздувается). Счётчик
 * у заголовка группы — «включено/всего», видно, сколько колонок добавит
 * включение группы целиком.
 */
export function ViewSettings({
  viewKey,
  defs,
  supportsWrap = true,
  supportsPin = true,
}: {
  viewKey: string;
  defs: FieldDef[];
  /** Показывать переключатель «Перенос текста» (выключено для дерева-графа задач с фиксированной высотой строки). */
  supportsWrap?: boolean;
  /** Показывать булавки закрепления конкретных колонок слева (#1836). */
  supportsPin?: boolean;
}) {
  const {
    fields,
    toggleField,
    togglePin,
    unpinAll,
    pinnedCount,
    reset,
    resetWidths,
    hasManualWidths,
    tablePrefs,
    setWrapText,
  } = useViewFields(viewKey, defs);
  const [query, setQuery] = useState('');
  const groups = groupViewFields(fields, query);
  const searchable = fields.length >= VIEW_FIELDS_SEARCH_THRESHOLD;
  const showDisplaySection = supportsWrap && query.trim().length === 0;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Поиск живёт в рамках открытой шестерёнки: закрыли — чистый список.
        if (!open) setQuery('');
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={ui.common.viewSettings}
          className="text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Settings2 />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {searchable ? (
          // Поле поиска липнет к верху прокручиваемого списка. keydown
          // останавливаем: иначе Radix перехватывает стрелки/буквы типом
          // навигации меню и курсор уезжает из поля. Escape не глушим —
          // он закрывает меню (обработчик Radix выше по дереву).
          <div className="sticky top-0 z-10 bg-popover px-0.5 pt-0.5 pb-1">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') event.stopPropagation();
              }}
              placeholder={ui.common.searchPlaceholder}
              aria-label={ui.common.searchPlaceholder}
              className="h-7 text-xs"
            />
          </div>
        ) : null}
        {showDisplaySection ? (
          <div>
            <div className="mx-0.5 mt-1 flex items-center justify-between gap-2 rounded-md bg-muted/50 px-1.5 py-1">
              <span className="min-w-0 truncate text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                {ui.common.viewDisplay}
              </span>
            </div>
            <DropdownMenuGroup>
              <DropdownMenuCheckboxItem
                checked={tablePrefs.wrapText}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) => setWrapText(checked === true)}
              >
                <span className="whitespace-nowrap">{ui.common.wrapTableText}</span>
              </DropdownMenuCheckboxItem>
            </DropdownMenuGroup>
          </div>
        ) : null}
        {groups.length === 0 ? (
          <div className="px-1.5 py-1.5 text-body-xs text-muted-foreground">
            {ui.filters.notFound}
          </div>
        ) : null}
        {groups.map((group) => (
          <div key={group.id}>
            {/* Заголовок группы — плотный NodeLabel на ступени тона: в длинном
                реестре (атрибутов до 1000) секция должна читаться полосой, а
                не ещё одной серой строкой среди пунктов. */}
            <div className="mx-0.5 mt-1 flex items-center justify-between gap-2 rounded-md bg-muted/50 px-1.5 py-1">
              <span className="min-w-0 truncate text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                {group.title}
              </span>
              <span
                className="shrink-0 font-mono text-label-xs text-muted-foreground tabular-nums"
                title={`${group.enabled} ${ui.formulas.views.count}`}
              >
                {group.enabled}/{group.fields.length}
              </span>
            </div>
            <DropdownMenuGroup>
              {group.fields.map((field) => (
                <div key={field.id} className="group/field relative flex items-center">
                  <DropdownMenuCheckboxItem
                    checked={field.visible}
                    disabled={field.locked}
                    onSelect={(event) => event.preventDefault()}
                    onCheckedChange={(checked) => toggleField(field.id, checked === true)}
                    className={cn('min-w-0 flex-1', supportsPin && field.visible && 'pr-12')}
                  >
                    <span className="min-w-0 truncate" title={field.label}>
                      {field.label}
                    </span>
                  </DropdownMenuCheckboxItem>
                  {supportsPin && field.visible ? (
                    <button
                      type="button"
                      aria-label={`${field.pinned ? ui.common.unpinColumn : ui.common.pinColumn}: ${field.label}`}
                      aria-pressed={Boolean(field.pinned)}
                      title={field.pinned ? ui.common.unpinColumn : ui.common.pinColumn}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        togglePin(field.id);
                      }}
                      className={cn(
                        'absolute right-7 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity hover:bg-accent',
                        field.pinned
                          ? 'text-primary opacity-100'
                          : 'text-muted-foreground opacity-0 group-hover/field:opacity-100 focus-visible:opacity-100 hover:text-foreground',
                      )}
                    >
                      <Pin className="size-3" strokeWidth={2} />
                    </button>
                  ) : null}
                </div>
              ))}
            </DropdownMenuGroup>
          </div>
        ))}
        {/* Прилипший футер сброса: в длинном списке атрибутов кнопки сброса
            всегда под рукой без прокрутки в самый низ (#1836). */}
        <div className="sticky bottom-0 z-10 bg-popover pt-1">
          <DropdownMenuSeparator className="mt-0" />
          {supportsPin && pinnedCount > 0 ? (
            <DropdownMenuItem onClick={unpinAll}>{ui.common.unpinAllColumns}</DropdownMenuItem>
          ) : null}
          <DropdownMenuItem disabled={!hasManualWidths} onClick={resetWidths}>
            {ui.common.resetColumnWidths}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={reset}>{ui.common.resetView}</DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
