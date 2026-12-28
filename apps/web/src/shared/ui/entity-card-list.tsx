import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { RowMenu, type RowMenuItem } from '../views/row-menu.js';
import type { RowSelection } from '../views/use-row-selection.js';

/**
 * Единый список карточек-строк для конфигурационных сущностей без табличных
 * колонок атрибутов (раздел «Автоматизация → Процессы»: показатели, действия,
 * связи типов проектов/папок/задач, «Где используется», «Без проекта»).
 *
 * Заменяет тяжеловесную `DataTable` + `ViewSettings` там, где у сущности есть
 * только иконка, название, компактные бейджи, однострочная сводка и действия
 * строки — без «выдавленных» колонок и пустой настройки видимости колонок.
 */
export function EntityCardList<T>({
  items,
  itemKey,
  label,
  emptyTitle,
  emptyDescription,
  selection,
  icon,
  title,
  badges,
  subtitle,
  trailing,
  rowMenu,
  onOpen,
  className,
}: {
  items: readonly T[];
  itemKey: (item: T) => string;
  /** Доступное имя списка (aria-label). */
  label: string;
  /** Короткий заголовок пустого состояния (опционально). */
  emptyTitle?: string;
  /** Пояснение пустого состояния (опционально). */
  emptyDescription?: string;
  /** Множественный выбор для `BulkIsland` (опционально). */
  selection?: RowSelection;
  /** Значок или тайл сущности слева. */
  icon: (item: T) => ReactNode;
  /** Основное название строки. */
  title: (item: T) => string;
  /** Компактные бейджи рядом с названием (например, «Указатель», «Архив»). */
  badges?: (item: T) => ReactNode;
  /** Спокойный однострочный подзаголовок (описание, сводка правила/папок). */
  subtitle?: (item: T) => string | null | undefined;
  /** Дополнительные контролы справа (например, тумблер привязки, порядок, удаление). */
  trailing?: (item: T, index: number) => ReactNode;
  /** Пункты контекстного меню строки (`RowMenu`). */
  rowMenu?: (item: T) => RowMenuItem[];
  /** Клик по карточке: передаёт элемент строки для shared-element анимации карточки. */
  onOpen?: (item: T, rowEl: HTMLElement) => void;
  className?: string;
}) {
  if (items.length === 0) {
    return (
      <div
        className={cn(
          'flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-y-auto px-6 pb-6',
          className,
        )}
      >
        <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border p-8">
          <Empty>
            {emptyTitle ? <EmptyTitle>{emptyTitle}</EmptyTitle> : null}
            {emptyDescription ? <EmptyDescription>{emptyDescription}</EmptyDescription> : null}
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        '@container/entity-list flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 pb-6 @[620px]/entity-list:px-6',
        className,
      )}
    >
      <ul role="list" aria-label={label} className="flex w-full min-w-0 flex-col gap-2">
        {items.map((item, index) => {
          const id = itemKey(item);
          const selected = selection?.selected.has(id) ?? false;
          const sub = subtitle?.(item)?.trim() || null;
          const menuItems = rowMenu?.(item) ?? [];
          const clickable = Boolean(onOpen);

          return (
            <li
              key={id}
              role="listitem"
              tabIndex={clickable ? 0 : undefined}
              onClick={(e) => {
                if (!onOpen) return;
                if (
                  (e.target as HTMLElement).closest('button,a,input,[role=checkbox],[role=switch]')
                )
                  return;
                onOpen(item, e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (!onOpen) return;
                if (e.key !== 'Enter' && e.key !== ' ') return;
                if (
                  (e.target as HTMLElement).closest('button,a,input,[role=checkbox],[role=switch]')
                )
                  return;
                e.preventDefault();
                onOpen(item, e.currentTarget);
              }}
              className={cn(
                // Адаптивная карточка (#1966): на узких панелях (< 620px, например 1024×768
                // с развёрнутой левой колонкой) контролы справа уходят в отдельную нижнюю строку,
                // чтобы название и бейджи статуса всегда оставались читаемыми и не перекрывали тумблер.
                'flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 transition-colors @[620px]/entity-list:flex-row @[620px]/entity-list:items-center @[620px]/entity-list:gap-3',
                clickable &&
                  'cursor-pointer hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring',
                selected && 'border-primary/40 bg-accent/35',
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5 @[620px]/entity-list:items-center @[620px]/entity-list:gap-3">
                {selection ? (
                  <span
                    className="flex shrink-0 items-center"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <Checkbox
                      checked={selected}
                      onCheckedChange={() => selection.toggle(id)}
                      aria-label={ui.common.selectRow}
                    />
                  </span>
                ) : null}

                <span className="flex shrink-0 items-center">{icon(item)}</span>

                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @[620px]/entity-list:flex-nowrap @[620px]/entity-list:overflow-hidden">
                    <span
                      className="min-w-0 text-sm leading-snug font-medium break-words text-foreground @[620px]/entity-list:truncate"
                      title={title(item)}
                    >
                      {title(item)}
                    </span>
                    {badges ? badges(item) : null}
                  </div>
                  {sub ? (
                    <p className="mt-0.5 truncate text-xs text-muted-foreground" title={sub}>
                      {sub}
                    </p>
                  ) : null}
                </div>
              </div>

              {trailing || menuItems.length > 0 ? (
                <div
                  className="flex shrink-0 items-center justify-end gap-1 self-end @[620px]/entity-list:self-auto @[620px]/entity-list:justify-start"
                  onClick={(e) => e.stopPropagation()}
                >
                  {trailing ? trailing(item, index) : null}
                  {menuItems.length > 0 ? <RowMenu items={menuItems} align="end" /> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
