import { Building2, Plus, UserRound, Users } from 'lucide-react';
import type { DepartmentNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { plural, withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardStats } from '../lib/department-card-stats.js';
import { StructureNodeFooter } from './structure-node-footer.js';

/** Запасной габарит карточки структуры (H) и вертикального зазора до ряда
 *  детей для standalone-тестов, скелетона и первого кадра до замера.
 *  В живом дереве высота измеряется `useStructureCardLayout` (#1287): по всем
 *  видимым карточкам берётся максимум строк каждого поля (название, имя,
 *  должность, зам), применяется всем, затем измеряется фактическая высота
 *  самой заполненной карточки — одна на все, без произвольного запаса снизу.
 *  `calc(10.25rem + 64px)` — прежний верхний габарит при `--ui-scale: 1.25`;
 *  он больше не задаёт живую высоту. */
export const STRUCTURE_CARD_HEIGHT = 'calc(10.25rem + 64px)';

/** Ширина карточки и её слота (#1287): 288 px — под реальные ФИО и должности
 *  руководителей. Одна константа на слот, карточку и скелетон канваса, иначе
 *  placeholder разъезжается с живым деревом. */
export const STRUCTURE_CARD_WIDTH_CLASS = 'w-72';

/**
 * Карточка отдела на канвасе структуры (#768, пакет 16.11.2026):
 * шапка (название — одна строка, при нехватке две, полный текст в подсказке;
 * иконка главной без подписи) → руководитель (аватар 38 px по центру блока
 * «имя + должность», имя с чипом команды сразу после имени, должность под
 * именем на всю ширину) → два столбца («Подчинённые» и «Заместители», слева) →
 * футер с числом отделов по центру и шевроном раскрытия (#1287). Текстовые
 * поля — до двух строк, дальше многоточие. Строки глобальные: если хотя бы
 * у одной карточки поле занимает две строки, все карточки резервируют две;
 * высота одна на все и измеряется по самой заполненной карточке.
 *
 * Слот узла — ТОЛЬКО карточка фиксированной высоты `STRUCTURE_CARD_HEIGHT`;
 * ряд детей — абсолютный слой под родителем: раскрытие не меняет x карточек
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
  onSelect,
  onToggle,
  onCreateChild,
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
  onSelect: (id: string) => void;
  /** Шеврон футера: свернуть ветку / раскрыть узел. */
  onToggle: (id: string) => void;
  onCreateChild: (parentId: string) => void;
}) {
  const isMain = node.id === mainId;
  const isMine = myDepartmentId !== null && node.id === myDepartmentId;
  const selected = selectedId === node.id;
  const onRoute = !selected && routeIds.has(node.id);
  const expanded = expandedIds.has(node.id);
  const visibleChildren = childrenOf(node);
  const stats = statsById.get(node.id);
  const head = stats?.head ?? null;
  const deputies = stats?.deputies ?? [];
  const subordinatesCount = stats?.subordinates.length ?? 0;
  const teamCount = stats?.teamCount ?? 0;
  // Футер/шеврон активны на маршруте к выбранному; у выбранной — если раскрыта.
  const footerActive = (selected || onRoute) && expanded;
  const deputy = deputies[0] ?? null;
  // null — идёт замер: карточки auto-высоты, ряд детей без зазора (не виден
  // до отрисовки). Число — общая измеренная высота; undefined — standalone
  // тест/скелетон, запасной габарит.
  const cardHeightStyle = cardHeight === null ? 'auto' : (cardHeight ?? STRUCTURE_CARD_HEIGHT);
  const childOffset =
    cardHeight === null
      ? '0px'
      : cardHeight === undefined
        ? STRUCTURE_CARD_HEIGHT
        : `${cardHeight}px`;
  return (
    <div
      data-structure-slot={node.id}
      className={cn('relative flex flex-col items-center', STRUCTURE_CARD_WIDTH_CLASS)}
    >
      <div
        ref={(element) => {
          if (!element) return;
          nodeRefs.current.set(node.id, element);
          return () => {
            nodeRefs.current.delete(node.id);
          };
        }}
        data-tree-node={node.id}
        style={{ height: cardHeightStyle }}
        className={cn(
          'node-panel relative flex flex-col transition-colors',
          STRUCTURE_CARD_WIDTH_CLASS,
          !selected && !onRoute && 'hover:border-input',
          // Предок маршрута — линия следа: тон линии + мягкое свечение
          // (вердикт 16.11.2026: пунктирная «/45» читалась бледнее ребра).
          onRoute && 'border-foreground shadow-[0_0_6px_var(--glow)]',
          selected &&
            'border-foreground shadow-[0_0_0_2px_var(--foreground),0_0_14px_-2px_var(--glow)]',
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
        <button
          type="button"
          onClick={() => onSelect(node.id)}
          className="relative flex min-h-0 flex-1 flex-col px-3 pt-2.5 pb-2 text-left"
        >
          {/* Шапка выровнена по ПЕРВОЙ строке названия: иконка главной стоит
              по её центру (высота 24px). Название — одна строка по умолчанию,
              при нехватке переносится на вторую, дальше многоточие (#1287).
              Высота карточки одна на все, поэтому шапка/руководитель/статистика
              идут за текстом, а футер прижат к низу. Подписи «Компания» справа
              больше нет: главную карточку читают по иконке и тонировке. */}
          <span className="flex items-start gap-1.5">
            {isMain ? (
              <span data-main-icon className="flex h-[24px] shrink-0 items-center">
                <span className="flex size-5 items-center justify-center rounded-md border border-border bg-card">
                  <Building2 className="size-3.5 text-muted-foreground" aria-hidden />
                </span>
              </span>
            ) : null}
            <span
              data-structure-field="name"
              style={{ minHeight: 'var(--structure-name-min-h, 0px)' }}
              className="line-clamp-2 min-w-0 flex-1 break-words text-base font-semibold"
              title={node.name}
            >
              {node.name}
            </span>
          </span>

          <span className="mt-2.5 flex items-center gap-2">
            {head ? (
              <PersonAvatar
                name={head.name}
                avatarUrl={head.avatarUrl}
                className="size-[36px] shrink-0"
              />
            ) : (
              <span
                title={ui.employees.noHead}
                className="flex size-[38px] shrink-0 items-center justify-center rounded-full border border-dashed border-border"
              >
                <UserRound className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  data-structure-field="head-name"
                  style={{ minHeight: 'var(--structure-head-name-min-h, 0px)' }}
                  className={cn(
                    'line-clamp-2 min-w-0 text-sm',
                    head ? 'text-foreground' : 'text-muted-foreground',
                  )}
                  title={head?.name ?? ui.employees.noHead}
                >
                  {head?.name ?? ui.employees.noHead}
                </span>
                <CountBadge
                  count={teamCount}
                  max={null}
                  size="xs"
                  tone="muted"
                  title={ui.employees.teamCount}
                  icon={<Users className="size-[0.6rem]" strokeWidth={1.75} aria-hidden />}
                  className="shrink-0 rounded-full border border-border px-1.5"
                  data-team-count
                />
              </span>
              <span className="block" style={{ minHeight: 'var(--structure-position-min-h, 0px)' }}>
                {head?.positionName ? (
                  <span
                    data-structure-field="position"
                    className="line-clamp-2 text-label-sm text-muted-foreground"
                    title={head.positionName}
                  >
                    {head.positionName}
                  </span>
                ) : null}
              </span>
            </span>
          </span>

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
              <span
                className="mt-0.5 block"
                style={{ minHeight: 'var(--structure-deputy-min-h, 0px)' }}
              >
                {deputies.length === 0 ? null : deputies.length === 1 && deputy ? (
                  <span className="flex items-center gap-1 text-label-sm text-foreground">
                    <PersonAvatar
                      name={deputy.displayName}
                      avatarUrl={deputy.avatarUrl}
                      className="size-4 shrink-0"
                    />
                    <span
                      data-structure-field="deputy"
                      className="line-clamp-2 min-w-0"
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
              visibleChildren.length > 0 ? 'top-full mt-3' : 'top-full',
            )}
          >
            <Plus className="size-3.5" />
          </button>
        )}
      </div>

      {visibleChildren.length > 0 && (
        <div
          data-structure-children={node.id}
          style={{
            top: `calc(100% + ${childOffset})`,
            zIndex: depth + 2,
          }}
          className="absolute left-1/2 flex -translate-x-1/2 items-start gap-4"
        >
          {visibleChildren.map((child) => (
            <StructureNode
              key={child.id}
              node={child}
              depth={depth + 1}
              mainId={mainId}
              myDepartmentId={myDepartmentId}
              selectedId={selectedId}
              routeIds={routeIds}
              expandedIds={expandedIds}
              canManage={canManage}
              childrenOf={childrenOf}
              statsById={statsById}
              nodeRefs={nodeRefs}
              cardHeight={cardHeight}
              onSelect={onSelect}
              onToggle={onToggle}
              onCreateChild={onCreateChild}
            />
          ))}
        </div>
      )}
    </div>
  );
}
