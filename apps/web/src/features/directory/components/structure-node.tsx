import { Building2, GripVertical, Plus } from 'lucide-react';
import type { DepartmentNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { plural, withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardStats } from '../lib/department-card-stats.js';
import type { StructureDragState } from '../lib/use-structure-dnd.js';
import { StructureChildrenBranch } from './structure-children-branch.js';
import { StructureNodeFooter } from './structure-node-footer.js';
import { StructureNodeHead } from './structure-node-head.js';

/** Запасной габарит карточки структуры (H) для standalone-тестов, скелетона и
 *  первого кадра до замера; живая высота измеряется `useStructureCardLayout`
 *  по самой заполненной карточке. Ширина — 288 px
 *  (`STRUCTURE_CARD_WIDTH_CLASS`). */
export const STRUCTURE_CARD_HEIGHT = 'calc(10.25rem + 64px)';

/** Ширина карточки и её слота (#1287): 288 px (360 px на экране при
 *  `--ui-scale: 1.25`). «Руководитель не назначен» + аватар + чип влезают
 *  в одну строку; текстовые поля — до двух строк. Одна константа на слот,
 *  карточку и скелетон канваса. */
export const STRUCTURE_CARD_WIDTH_CLASS = 'w-72';

/**
 * Карточка отдела на канвасе структуры (#768, пакет 16.11.2026):
 * шапка (название — до двух строк, полный текст в подсказке; строки названия
 * глобальные: если у одной карточки две — у всех резервируется вторая; иконка
 * главной без подписи) → руководитель (аватар 38 px по центру блока
 * «ФИО + должность»; имя и должность — до двух строк, без пустой строки между
 * ними, если влезли в одну; чип команды по центру строк имени) → два столбца
 * («Подчинённые» и «Заместители», слева; заместитель — до двух строк, без
 * выхода за карточку) → футер с числом отделов по центру и шевроном раскрытия
 * (#1287). Ширина — 288 px (360 на экране); высота одна на все, измеряется по
 * самой заполненной карточке.
 *
 * Слот узла — карточка общей высоты: живая высота измеряется
 * `useStructureCardLayout` по самой заполненной карточке (до первого замера —
 * запасной `STRUCTURE_CARD_HEIGHT`); ряд детей — абсолютный слой под родителем: раскрытие не меняет x карточек
 * других уровней, дети могут заходить под соседей (модель Битрикса). Шеврон
 * сворачивает ветку целиком, у карточки без отделов его нет. Под ВЫБРАННОЙ
 * карточкой администратору — «плюс»: на линии при видимых детях, иначе
 * вплотную к низу. Выделение: предки — контур в тоне маршрута, выбранная —
 * толще плюс кольцо; габарит не меняется, соседи не двигаются. Бейдж
 * «Ваше подразделение» — на карточке моего отдела (вердикт 16.11.2026).
 * Действий на карточке нет (#1118): «⋯» отдела — только в шапке правой
 * панели, у карточки остаются выбор и «плюс» создания подразделения.
 */
export function StructureNode({
  node,
  depth,
  mainId,
  myDepartmentId,
  selectedId,
  routeIds,
  expandedIds,
  canManage,
  childrenOf,
  statsById,
  nodeRefs,
  cardHeight,
  siblingMode = 'row',
  suppressChildren = false,
  isProbe = false,
  dragState = null,
  onSelect,
  onToggle,
  onCreateChild,
  onStartDrag,
}: {
  node: DepartmentNode;
  /** Глубина в дереве — для порядка наложения рядов детей. */
  depth: number;
  mainId: string | null;
  /** Мой активный отдел — для бейджа «Ваше подразделение» (нет — бейджа нет). */
  myDepartmentId: string | null;
  selectedId: string | null;
  /** Отделы маршрута «главная → выбранное» — контуры предков. */
  routeIds: ReadonlySet<string>;
  /** Узлы, чьи дети сейчас видны (аккордеон; свёрнутые шевроном исключены). */
  expandedIds: ReadonlySet<string>;
  canManage: boolean;
  /** Видимые дети узла по цепочке раскрытий (пусто — ветка свёрнута). */
  childrenOf: (node: DepartmentNode) => DepartmentNode[];
  statsById: ReadonlyMap<string, DepartmentCardStats>;
  nodeRefs: React.RefObject<Map<string, HTMLDivElement>>;
  /** Общая измеренная высота карточек; `null` — идёт замер, высота auto. */
  cardHeight?: number | null;
  /** Режим родительского уровня (строка или гребёнка) — для ручки перетаскивания (#1483). */
  siblingMode?: 'row' | 'comb';
  /** Дети рендерятся снаружи (ниже всей колоночной гребёнки, #1483). */
  suppressChildren?: boolean;
  /** Скрытая карточка одноразового замера высот по всему дереву (#1483). */
  isProbe?: boolean;
  /** Активное состояние перетаскивания (для подсветки слотов и исходной карточки). */
  dragState?: StructureDragState | null;
  onSelect: (id: string) => void;
  /** Шеврон футера: свернуть ветку / раскрыть узел. */
  onToggle: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  onStartDrag?: (
    event: React.PointerEvent<HTMLButtonElement>,
    info: { node: DepartmentNode; parentId: string; mode: 'row' | 'comb' },
  ) => void;
}) {
  const isMain = node.id === mainId;
  const isMine = myDepartmentId !== null && node.id === myDepartmentId;
  const selected = !isProbe && selectedId === node.id;
  const onRoute = !isProbe && !selected && routeIds.has(node.id);
  const expanded = expandedIds.has(node.id);
  const visibleChildren = isProbe ? [] : childrenOf(node);
  const canDrag = canManage && !isProbe && node.parentId !== null && onStartDrag !== undefined;
  const isDragged = !isProbe && dragState?.draggedId === node.id;
  const stats = statsById.get(node.id);
  const head = stats?.head ?? null;
  // В скрытом измерителе высот (`isProbe`) отключаем загрузку фото аватаров:
  // размер аватаров фиксирован (36px/16px), а без этого Radix Avatar запускает
  // HTTP-запросы за фото всех свёрнутых отделов (#1483).
  const probeSafeHead = isProbe && head ? { ...head, avatarUrl: null } : head;
  const deputies = stats?.deputies ?? [];
  const subordinatesCount = stats?.subordinates.length ?? 0;
  const teamCount = stats?.teamCount ?? 0;
  // Футер/шеврон активны на маршруте к выбранному; у выбранной — если раскрыта.
  const footerActive = (selected || onRoute) && expanded;
  const deputy = deputies[0] ?? null;
  const cardHeightStyle = cardHeight === null ? 'auto' : (cardHeight ?? STRUCTURE_CARD_HEIGHT);
  // На фазе перемера (`cardHeight === null`) не схлопываем дочерний ряд в 0px —
  // держим запасную высоту, чтобы ветки не подпрыгивали вплотную к родителю.
  const childOffset = cardHeight ? `${cardHeight}px` : STRUCTURE_CARD_HEIGHT;
  return (
    <div
      data-structure-slot={isProbe ? undefined : node.id}
      className={cn('relative flex flex-col items-center', STRUCTURE_CARD_WIDTH_CLASS)}
    >
      <div
        ref={
          isProbe
            ? undefined
            : (element) => {
                if (!element) return;
                nodeRefs.current.set(node.id, element);
                return () => {
                  nodeRefs.current.delete(node.id);
                };
              }
        }
        data-tree-node={node.id}
        style={{ height: cardHeightStyle }}
        className={cn(
          'group/card node-panel relative flex flex-col transition-colors',
          STRUCTURE_CARD_WIDTH_CLASS,
          !selected && !onRoute && 'hover:border-input',
          // Предок маршрута — линия следа: тон линии + мягкое свечение
          // (вердикт 16.11.2026: пунктирная «/45» читалась бледнее ребра).
          onRoute && 'border-foreground shadow-[0_0_6px_var(--glow)]',
          selected &&
            'border-foreground shadow-[0_0_0_2px_var(--foreground),0_0_14px_-2px_var(--glow)]',
          isDragged && 'border-dashed opacity-40',
        )}
      >
        {/* Тонировка главной/выбранной — ОТДЕЛЬНЫЙ слой поверх непрозрачного
            фона node-panel: bg-accent/20|40 на самой карточке делал её
            полупрозрачной (сквозь карточку просвечивали линии и свечение, #768). */}
        {isMain || selected ? (
          <span
            aria-hidden
            data-card-tint
            className={cn(
              'pointer-events-none absolute inset-0 rounded-[inherit]',
              selected ? 'bg-accent/40' : 'bg-accent/20',
            )}
          />
        ) : null}
        {/* «Ваше подразделение» — на верхнем правом краю МОЕЙ карточки, вне потока
            шапки: иначе бейдж съедал место названия. Кольцо цвета
            карточки отделяет пилюлю от контура. Тон нейтральный (вердикт
            17.11.2026): метка не претендует на акцент модуля — он у «Пригласить». */}
        {isMine ? (
          <span
            data-my-department
            className="pointer-events-none absolute -top-2 right-2 z-20 rounded-full bg-foreground px-1.5 py-0.5 text-label-xs font-medium text-background ring-2 ring-card"
          >
            {ui.employees.myDepartment}
          </span>
        ) : null}
        {/* Ручка перетаскивания для администратора (#1483): появляется по ховеру
            поверх угла карточки (absolute — не двигает название и высоту). */}
        {canDrag ? (
          <button
            type="button"
            data-drag-handle={node.id}
            aria-label={ui.employees.dragDepartmentHandle}
            title={ui.employees.dragDepartmentHandle}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) =>
              onStartDrag(event, { node, parentId: node.parentId!, mode: siblingMode })
            }
            className="absolute top-2.5 right-2 z-10 flex size-6 cursor-grab items-center justify-center rounded-md bg-card/90 text-muted-foreground opacity-0 ring-1 ring-border/70 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/card:opacity-100 active:cursor-grabbing"
          >
            <GripVertical className="size-[0.8rem]" strokeWidth={1.75} aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onSelect(node.id)}
          className="relative flex min-h-0 flex-1 flex-col px-3 pt-2.5 pb-2 text-left"
        >
          {/* Шапка выровнена по ПЕРВОЙ строке названия: иконка главной стоит
              по её центру (высота 24px). Название — одна строка по умолчанию,
              при нехватке переносится на вторую, дальше многоточие (#1287).
              Название и зона руководителя держат общие minHeight по дереву
              (`--structure-name-min-h`, `--structure-head-min-h`), поэтому
              аватарки, статистика и футер соседей стоят на одних линиях.
              Подписи «Компания» справа больше нет: главную карточку читают
              по иконке и тонировке. */}
          <span className="flex items-start gap-1.5">
            {isMain ? (
              <span data-main-icon className="flex h-[24px] shrink-0 items-center">
                <span className="flex size-5 items-center justify-center rounded-md border border-border bg-card">
                  <Building2 className="size-3.5 text-muted-foreground" aria-hidden />
                </span>
              </span>
            ) : null}
            <span
              data-card-title
              data-structure-field="name"
              style={{ minHeight: 'var(--structure-name-min-h, 0px)' }}
              className="line-clamp-2 min-w-0 flex-1 break-words text-base font-semibold"
              title={node.name}
            >
              {node.name}
            </span>
          </span>

          <StructureNodeHead head={probeSafeHead} teamCount={teamCount} />

          <span className="mt-2.5 grid grid-cols-2 gap-x-2">
            <span className="min-w-0">
              <span className="block truncate text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                {ui.employees.subordinates}
              </span>
              <span className="mt-0.5 block truncate text-label-sm text-foreground tabular-nums">
                {subordinatesCount} {plural(subordinatesCount, ui.employees.employeeForms)}
              </span>
            </span>
            <span className="min-w-0">
              <span className="block truncate text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                {ui.employees.deputies}
              </span>
              <span className="mt-0.5 flex min-w-0 items-center">
                {deputies.length === 0 ? null : deputies.length === 1 && deputy ? (
                  <span className="flex min-w-0 items-center gap-1 text-label-sm text-foreground">
                    <PersonAvatar
                      name={deputy.displayName}
                      avatarUrl={isProbe ? null : deputy.avatarUrl}
                      className="size-4 shrink-0"
                    />
                    <span
                      data-deputy-name
                      className="line-clamp-2 min-w-0 break-words"
                      title={deputy.displayName}
                    >
                      {withoutPatronymic(deputy.displayName)}
                    </span>
                  </span>
                ) : (
                  <span className="block truncate text-label-sm text-foreground tabular-nums">
                    {deputies.length} {plural(deputies.length, ui.employees.employeeForms)}
                  </span>
                )}
              </span>
            </span>
          </span>
        </button>

        <StructureNodeFooter
          node={node}
          expanded={expanded}
          active={footerActive}
          onToggle={onToggle}
        />

        {canManage && selected && (
          <button
            type="button"
            aria-label={ui.employees.addSubdepartment}
            title={ui.employees.addSubdepartment}
            data-plus={visibleChildren.length > 0 ? 'line' : 'flush'}
            onClick={(event) => {
              event.stopPropagation();
              onCreateChild(node.id);
            }}
            className={cn(
              'absolute left-1/2 z-10 flex size-6 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:border-input hover:text-foreground',
              visibleChildren.length > 0
                ? 'top-full mt-3'
                : siblingMode === 'comb'
                  ? 'top-full mt-1'
                  : 'top-full',
            )}
          >
            <Plus className="size-3.5" />
          </button>
        )}
      </div>

      {!suppressChildren && visibleChildren.length > 0 && (
        <StructureChildrenBranch
          parent={node}
          children={visibleChildren}
          depth={depth}
          childOffset={childOffset}
          shared={{
            mainId,
            myDepartmentId,
            selectedId,
            routeIds,
            expandedIds,
            canManage,
            childrenOf,
            statsById,
            nodeRefs,
            cardHeight,
            dragState,
            onSelect,
            onToggle,
            onCreateChild,
            onStartDrag,
          }}
        />
      )}
    </div>
  );
}
