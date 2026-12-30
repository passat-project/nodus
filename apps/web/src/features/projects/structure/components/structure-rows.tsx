import { memo, type CSSProperties } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { cn } from '@nodus/ui/lib/utils';

import { attributeRefs } from '../../../../shared/views/attribute-fields.js';
import { uiPx } from '../../../../shared/ui/ui-scale.js';
import {
  BranchButton,
  InsertLine,
  LeadingCell,
  nodeCell,
  rowBase,
  structureRowHeightClass,
  taskCell,
} from './structure-cells.js';
import { StructureNoNodeRowView, StructureRowCell } from './structure-row-cell.js';

export { StructureNoNodeRowView };
import {
  sameNodeRowProps,
  sameTaskRowProps,
  type StructureNodeRowProps,
  type StructureTaskRowProps,
} from './structure-row-props.js';
import { StructureContextMenu } from './structure-menus.js';
import { FolderRowActionSplit } from './folder-row-action-split.js';
import { NodeRowQuickActions } from './structure-row-actions.js';

/** Строки таблицы структуры: узел-папка, задача-лист и секция «Без узла».
 *  Вложенность — отступами в ячейке названия (как в проводнике), без
 *  колонки графа, линий и точек. Пустые ячейки — пустые (без дефисов).
 *  Атрибутные ячейки (#632) получают определения и ссылки: у папок — срез
 *  структуры, у задач — ссылки самой задачи. */

const INDENT = uiPx(24);

const combineRefs =
  (...refs: ((el: HTMLElement | null) => void)[]) =>
  (el: HTMLElement | null) => {
    for (const ref of refs) ref(el);
  };

function StructureNodeRowInner({
  row,
  kind,
  collapsed,
  onToggle,
  selected,
  active,
  onToggleSelected,
  onSelect,
  items,
  zone,
  invalid,
  isDragging,
  fields,
  attributes,
  refs,
  grid,
  showSelection,
  readOnly,
  wrapText = false,
  stickyLayout,
  projectId,
  onRunFolderAction,
  chatSummary,
  canOpenChat = false,
  onOpenChat,
  onOpenProperties,
}: StructureNodeRowProps) {
  const drag = useDraggable({
    id: `node:${row.node.id}`,
    data: { kind: 'node', nodeId: row.node.id },
    disabled: readOnly,
  });
  const drop = useDroppable({ id: `node:${row.node.id}` });
  const style: CSSProperties = { gridTemplateColumns: grid.templateColumns };
  const stickyActive = stickyLayout?.active ?? false;

  return (
    <StructureContextMenu
      items={items}
      projectId={projectId}
      node={row.node}
      hasFolderActions={(kind?.actions?.length ?? 0) > 0}
      onRunFolderAction={onRunFolderAction}
    >
      <div
        ref={combineRefs(drag.setNodeRef, drop.setNodeRef)}
        {...(readOnly ? {} : drag.attributes)}
        {...(readOnly ? {} : drag.listeners)}
        role="row"
        tabIndex={0}
        aria-expanded={row.hasChildren ? !collapsed : undefined}
        aria-selected={active || undefined}
        data-active={active || undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button,a,input,[role=button]')) return;
          onSelect();
          // Одиночный клик по ветке раскрывает/сворачивает её, не открывая панель свойств (#2068).
          if (row.hasChildren) onToggle();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          // Шеврон и другие контролы внутри строки обрабатывают клавишу сами.
          if ((e.target as HTMLElement).closest('button,a,input,[role=button]')) return;
          e.preventDefault();
          // Ветка: Enter — раскрыть/свернуть, пробел — выбрать строку;
          // лист: и Enter, и пробел — выбор (#731).
          if (row.hasChildren && e.key === 'Enter') onToggle();
          else onSelect();
        }}
        style={style}
        className={cn(
          'group/row',
          rowBase,
          structureRowHeightClass(wrapText),
          'bg-muted/25 hover:bg-accent/30',
          !readOnly && 'cursor-grab',
          active && 'bg-accent/30 ring-1 ring-ring/20 ring-inset',
          selected && 'bg-accent/50',
          isDragging && 'opacity-40',
          zone === 'into' && !invalid && 'bg-accent/60 ring-1 ring-ring/40 ring-inset',
          invalid && 'ring-1 ring-danger/40 ring-inset',
        )}
      >
        <InsertLine zone={zone === 'before' || zone === 'after' ? zone : null} />
        <LeadingCell
          selected={selected}
          onToggleSelected={onToggleSelected}
          items={items}
          showSelection={showSelection}
          sticky={stickyActive}
          surface="muted-row"
        />
        {fields.map((field) => {
          const stickyLeft = stickyActive ? stickyLayout?.leftById[field.id] : undefined;
          const isLastSticky = stickyLeft !== undefined && stickyLayout?.lastPinnedId === field.id;
          return (
            <StructureRowCell
              key={field.id}
              fieldId={field.id}
              stickyLeft={stickyLeft}
              showDivider={isLastSticky && Boolean(stickyLayout?.showDivider)}
              surface="muted-row"
              selected={selected}
              wrapText={wrapText}
              indentPx={field.id === 'name' ? row.depth * INDENT : undefined}
            >
              {field.id === 'name' ? (
                <>
                  {row.hasChildren ? (
                    <BranchButton collapsed={collapsed} onToggle={onToggle} />
                  ) : (
                    <span className="size-5 shrink-0" />
                  )}
                  {nodeCell(row, field.id, kind, attributes, refs)}
                  {collapsed && row.descendantCount > 0 ? (
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      +{row.descendantCount}
                    </span>
                  ) : null}
                  <NodeRowQuickActions
                    chatSummary={chatSummary}
                    canOpenChat={canOpenChat}
                    onOpenChat={onOpenChat}
                    onOpenProperties={onOpenProperties}
                  />
                  {!readOnly &&
                  projectId &&
                  onRunFolderAction &&
                  (kind?.actions?.length ?? 0) > 0 ? (
                    <FolderRowActionSplit
                      projectId={projectId}
                      node={row.node}
                      kindActions={kind!.actions ?? []}
                      onRunFolderAction={onRunFolderAction}
                    />
                  ) : null}
                </>
              ) : (
                nodeCell(row, field.id, kind, attributes, refs)
              )}
            </StructureRowCell>
          );
        })}
      </div>
    </StructureContextMenu>
  );
}

function StructureTaskRowInner({
  row,
  collapsed,
  onToggle,
  selected,
  onToggleSelected,
  items,
  onOpen,
  dragData,
  isDragging,
  fields,
  attributes,
  grid,
  showSelection,
  readOnly,
  wrapText = false,
  stickyLayout,
}: StructureTaskRowProps) {
  const drag = useDraggable({
    id: `task:${row.task.id}`,
    data: dragData,
    disabled: readOnly,
  });
  // Ссылки значений задачи — карта по id, одна на строку (ячеек может быть
  // несколько: ссылочные атрибуты и списки).
  const taskRefs = attributeRefs(row.task);
  const style: CSSProperties = { gridTemplateColumns: grid.templateColumns };
  const stickyActive = stickyLayout?.active ?? false;
  return (
    <StructureContextMenu items={items}>
      <div
        ref={drag.setNodeRef}
        {...(readOnly ? {} : drag.attributes)}
        {...(readOnly ? {} : drag.listeners)}
        role="row"
        tabIndex={0}
        aria-expanded={row.hasChildren ? !collapsed : undefined}
        onClick={(e) => onOpen(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(e.currentTarget);
          }
        }}
        style={style}
        className={cn(
          rowBase,
          structureRowHeightClass(wrapText),
          'cursor-pointer hover:bg-accent/40',
          selected && 'bg-accent/50',
          isDragging && 'opacity-40',
        )}
      >
        <LeadingCell
          selected={selected}
          onToggleSelected={onToggleSelected}
          items={items}
          showSelection={showSelection}
          sticky={stickyActive}
          surface="row"
        />
        {fields.map((field) => {
          const stickyLeft = stickyActive ? stickyLayout?.leftById[field.id] : undefined;
          const isLastSticky = stickyLeft !== undefined && stickyLayout?.lastPinnedId === field.id;
          return (
            <StructureRowCell
              key={field.id}
              fieldId={field.id}
              stickyLeft={stickyLeft}
              showDivider={isLastSticky && Boolean(stickyLayout?.showDivider)}
              surface="row"
              selected={selected}
              wrapText={wrapText}
              indentPx={field.id === 'name' ? row.depth * INDENT : undefined}
            >
              {field.id === 'name' ? (
                <>
                  {row.hasChildren ? (
                    <BranchButton collapsed={collapsed} onToggle={onToggle} />
                  ) : (
                    <span className="size-5 shrink-0" />
                  )}
                  {taskCell(row.task, field.id, attributes, taskRefs)}
                  {collapsed && row.descendantCount > 0 ? (
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      +{row.descendantCount}
                    </span>
                  ) : null}
                </>
              ) : (
                taskCell(row.task, field.id, attributes, taskRefs)
              )}
            </StructureRowCell>
          );
        })}
      </div>
    </StructureContextMenu>
  );
}

/** memo строки папки (A6-4): перерисовывается только при смене её данных. */
export const StructureNodeRowView = memo(StructureNodeRowInner, sameNodeRowProps);

/** memo строки задачи (A6-4): то же плюс содержимое payload переноса. */
export const StructureTaskRowView = memo(StructureTaskRowInner, sameTaskRowProps);
