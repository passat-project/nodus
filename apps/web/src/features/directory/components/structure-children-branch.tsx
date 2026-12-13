import type { DepartmentNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { DepartmentCardStats } from '../lib/department-card-stats.js';
import { MAX_COMB_COLUMNS, resolveChildrenLayout } from '../lib/structure-columns.js';
import type { StructureDragState } from '../lib/use-structure-dnd.js';
import { STRUCTURE_CARD_WIDTH_CLASS, StructureNode } from './structure-node.js';

/** Общие пропы дерева для рекурсивного рендера дочерних карточек (#1483). */
export interface StructureTreeSharedProps {
  mainId: string | null;
  myDepartmentId: string | null;
  selectedId: string | null;
  routeIds: ReadonlySet<string>;
  expandedIds: ReadonlySet<string>;
  canManage: boolean;
  childrenOf: (node: DepartmentNode) => DepartmentNode[];
  statsById: ReadonlyMap<string, DepartmentCardStats>;
  nodeRefs: React.RefObject<Map<string, HTMLDivElement>>;
  cardHeight?: number | null;
  dragState?: StructureDragState | null;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  onStartDrag?: (
    event: React.PointerEvent<HTMLButtonElement>,
    info: { node: DepartmentNode; parentId: string; mode: 'row' | 'comb' },
  ) => void;
}

/** Вертикальный шаг между родителем и началом колоночной гребёнки (место под `+` и шину). */
const COMB_TOP_OFFSET = '5.5rem';

/**
 * Дочерний уровень узла структуры (#1483): рендерит либо классический
 * горизонтальный ряд (до 6 детей без ручных колонок), либо колоночную гребёнку
 * (вертикальные столбцы с резервом слева под шину контура Nodus). Если внутри
 * гребёнки раскрыт узел с подотделами, его дети рисуются ниже всей гребёнки,
 * не ломая выравнивание колонок.
 */
export function StructureChildrenBranch({
  parent,
  children,
  depth,
  childOffset,
  positioned = 'absolute',
  shared,
}: {
  parent: DepartmentNode;
  children: DepartmentNode[];
  depth: number;
  childOffset: string;
  /** `absolute` — под обычной карточкой; `flow` — ниже всей гребёнки для раскрытого узла. */
  positioned?: 'absolute' | 'flow';
  shared: StructureTreeSharedProps;
}) {
  const layout = resolveChildrenLayout(children);
  const dragHere = shared.dragState?.parentId === parent.id ? shared.dragState : null;

  if (layout.mode === 'row') {
    const rowIndicator =
      dragHere?.drop?.indicator.kind === 'row' ? dragHere.drop.indicator.index : null;
    return (
      <div
        data-structure-children={parent.id}
        data-structure-layout="row"
        style={
          positioned === 'absolute'
            ? { top: `calc(100% + ${childOffset})`, zIndex: depth + 2 }
            : undefined
        }
        className={cn(
          'flex items-start gap-4',
          positioned === 'absolute' && 'absolute left-1/2 -translate-x-1/2',
        )}
      >
        {layout.items.map((child, index) => (
          <div key={child.id} className="relative flex items-start">
            {rowIndicator === index ? (
              <span
                aria-hidden
                data-drop-indicator="row"
                className="pointer-events-none absolute top-0 bottom-0 -left-2.5 z-30 w-0.5 rounded-full bg-primary"
              />
            ) : null}
            <StructureNode node={child} depth={depth + 1} siblingMode="row" {...shared} />
            {index === layout.items.length - 1 && rowIndicator === layout.items.length ? (
              <span
                aria-hidden
                data-drop-indicator="row"
                className="pointer-events-none absolute top-0 -right-2.5 bottom-0 z-30 w-0.5 rounded-full bg-primary"
              />
            ) : null}
          </div>
        ))}
      </div>
    );
  }

  // На одном уровне аккордеона одновременно раскрыт максимум один узел.
  const expandedChild = children.find((child) => shared.childrenOf(child).length > 0) ?? null;
  const combIndicator = dragHere?.drop?.indicator;
  const lastCol = layout.columns[layout.columns.length - 1];
  const draggedOnlyInLast =
    dragHere !== null && lastCol?.length === 1 && lastCol[0]?.id === dragHere.draggedId;
  const showNewColumnSlot =
    dragHere !== null && layout.columns.length < MAX_COMB_COLUMNS && !draggedOnlyInLast;
  const newColumnActive = combIndicator?.kind === 'new-column';

  return (
    <div
      data-structure-children={parent.id}
      data-structure-layout="comb"
      style={
        positioned === 'absolute'
          ? { top: `calc(100% + ${COMB_TOP_OFFSET})`, zIndex: depth + 2 }
          : undefined
      }
      className={cn(
        'flex flex-col items-center',
        positioned === 'absolute' && 'absolute left-1/2 -translate-x-1/2',
      )}
    >
      <div className="relative flex items-start gap-6">
        {layout.columns.map((column, colIndex) => (
          <div
            key={column[0]?.id ?? colIndex}
            data-structure-comb-col={colIndex}
            className="relative flex flex-col gap-8 pl-6"
          >
            {column.map((child, itemIndex) => (
              <div key={child.id} className="relative">
                {combIndicator?.kind === 'comb' &&
                combIndicator.column === colIndex &&
                combIndicator.index === itemIndex ? (
                  <span
                    aria-hidden
                    data-drop-indicator="comb"
                    className="pointer-events-none absolute right-0 -top-4 left-0 z-30 h-0.5 rounded-full bg-primary"
                  />
                ) : null}
                <StructureNode
                  node={child}
                  depth={depth + 1}
                  siblingMode="comb"
                  suppressChildren
                  {...shared}
                />
                {itemIndex === column.length - 1 &&
                combIndicator?.kind === 'comb' &&
                combIndicator.column === colIndex &&
                combIndicator.index === column.length ? (
                  <span
                    aria-hidden
                    data-drop-indicator="comb"
                    className="pointer-events-none absolute right-0 -bottom-4 left-0 z-30 h-0.5 rounded-full bg-primary"
                  />
                ) : null}
              </div>
            ))}
          </div>
        ))}
        {showNewColumnSlot ? (
          <div
            data-drop-new-column
            style={{ height: shared.cardHeight ? `${shared.cardHeight}px` : undefined }}
            className={cn(
              'absolute top-0 left-full ml-12 flex min-h-28 items-center justify-center rounded-xl border border-dashed text-sm font-medium transition-colors',
              STRUCTURE_CARD_WIDTH_CLASS,
              newColumnActive
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border/70 bg-card/30 text-muted-foreground',
            )}
          >
            {ui.employees.newStructureColumn}
          </div>
        ) : null}
      </div>

      {expandedChild ? (
        <div
          data-structure-comb-expanded={expandedChild.id}
          className="relative mt-20 flex justify-center"
        >
          <StructureChildrenBranch
            parent={expandedChild}
            children={shared.childrenOf(expandedChild)}
            depth={depth + 1}
            childOffset={childOffset}
            positioned="flow"
            shared={shared}
          />
        </div>
      ) : null}
    </div>
  );
}
