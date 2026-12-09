import { useState } from 'react';
import { Plus, RotateCcw, X } from 'lucide-react';
import type {
  CustomFieldDefinition,
  CustomFieldValues,
  FolderTreeNode,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';
import { allowedChildTreeNodes, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import type { CompositionExtraFolder, PreviewFolderItem } from './composition-model.js';

const c = ui.projectScheme.forms.composition;

/**
 * Самостоятельный блок «Дерево структуры» (#468 п.6, 8):
 * показывает итоговое дерево папок на всю ширину окна с шапкой (счётчик, «Сбросить правки»,
 * «+ Добавить в корень»), бейджем «уже есть» и точечной правкой любой ветки (`+` / `×`).
 */
export function CompositionPreviewStep({
  folderTree,
  kindsById,
  nodeFieldDefs = [],
  preview,
  disabled,
  hasOverrides = false,
  onRemove,
  onAddExtra,
  onResetOverrides,
}: {
  folderTree: ProjectFolderTree;
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs?: readonly CustomFieldDefinition[];
  preview: readonly PreviewFolderItem[];
  disabled: boolean;
  hasOverrides?: boolean;
  onRemove: (tempId: string) => void;
  onAddExtra: (extra: CompositionExtraFolder) => void;
  onResetOverrides?: () => void;
}) {
  const newCount = preview.filter((p) => !p.alreadyExists).length;
  const rootAllowed = allowedChildTreeNodes(folderTree, null).filter((n) => n.mode !== 'always');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {preview.length > 0 ? c.previewCount.replace('{count}', String(newCount)) : null}
        </span>
        <div className="flex items-center gap-1.5">
          {!disabled && hasOverrides && onResetOverrides ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={onResetOverrides}
            >
              <RotateCcw data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {c.previewResetOverrides}
            </Button>
          ) : null}
          {!disabled && rootAllowed.length > 0 ? (
            <AddExtraFolderPopover
              parent={null}
              allowedChildren={rootAllowed}
              kindsById={kindsById}
              nodeFieldDefs={nodeFieldDefs}
              onAdd={onAddExtra}
              triggerLabel={c.previewAddRoot}
            />
          ) : null}
        </div>
      </div>

      {preview.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-xs text-muted-foreground">
          {c.previewEmpty}
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {preview.map((item) => {
            const kind = kindsById.get(item.kindId) ?? null;
            const allowedChildren = allowedChildTreeNodes(folderTree, item.treeNodeId).filter(
              (n) => n.mode !== 'always',
            );
            return (
              <div
                key={item.tempId}
                style={{ paddingLeft: `${item.depth * 18 + 6}px` }}
                className="group flex items-center gap-2 rounded-md py-1 pr-1.5 text-xs transition-colors hover:bg-accent/50"
              >
                {kind ? (
                  <NodeKindTile
                    icon={kind.icon}
                    color={kind.color}
                    className="size-4 shrink-0 rounded"
                  />
                ) : null}
                <span className="min-w-0 flex-1 truncate text-foreground" title={item.name}>
                  {item.name}
                </span>
                {item.alreadyExists ? (
                  <NodeChip tone="muted">{c.previewAlreadyExists}</NodeChip>
                ) : null}
                {!disabled && allowedChildren.length > 0 ? (
                  <AddExtraFolderPopover
                    parent={item}
                    allowedChildren={allowedChildren}
                    kindsById={kindsById}
                    nodeFieldDefs={nodeFieldDefs}
                    onAdd={onAddExtra}
                  />
                ) : null}
                {!disabled && !item.alreadyExists && !item.isAlways ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-6 text-muted-foreground opacity-60 hover:text-danger group-hover:opacity-100"
                    title={c.previewRemoveFolder}
                    aria-label={`${c.previewRemoveFolder}: ${item.name}`}
                    onClick={() => onRemove(item.tempId)}
                  >
                    <X className="size-3" strokeWidth={1.75} />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Поповер точечного добавления разрешённой папки в корень или в конкретную ветку предпросмотра.
 *  Для узлов `list_values` предлагает выбор активного значения справочника с установкой `optionId` (#468). */
function AddExtraFolderPopover({
  parent,
  allowedChildren,
  kindsById,
  nodeFieldDefs,
  onAdd,
  triggerLabel,
}: {
  parent: PreviewFolderItem | null;
  allowedChildren: readonly FolderTreeNode[];
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  onAdd: (extra: CompositionExtraFolder) => void;
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pickedNode, setPickedNode] = useState<FolderTreeNode>(allowedChildren[0]!);
  const [name, setName] = useState('');
  const [optionId, setOptionId] = useState('');
  const activeNode = allowedChildren.find((n) => n.id === pickedNode.id) ?? allowedChildren[0]!;

  const listDef =
    activeNode.mode === 'list_values' && activeNode.listFieldId
      ? (nodeFieldDefs.find((d) => d.id === activeNode.listFieldId) ?? null)
      : null;
  const { data: dictItems = [] } = useDictionaryItems(listDef?.dictionary?.code ?? null);
  const allowedOptSet = activeNode.allowedOptionIds ? new Set(activeNode.allowedOptionIds) : null;
  const activeDictItems = dictItems.filter(
    (item) => item.isActive && (!allowedOptSet || allowedOptSet.has(item.id)),
  );
  const isListMode = activeNode.mode === 'list_values' && Boolean(activeNode.listFieldId);

  const parentTempId = parent ? (parent.existingNodeId ? null : parent.tempId) : null;
  const parentNodeId = parent ? parent.existingNodeId : null;

  const submit = () => {
    if (isListMode) {
      const pickedOpt = activeDictItems.find((i) => i.id === optionId);
      if (!pickedOpt) return;
      const cf: CustomFieldValues = {
        ...(activeNode.presetFields ?? {}),
        [activeNode.listFieldId!]: pickedOpt.id,
      };
      onAdd({
        tempId: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        parentTempId,
        parentNodeId,
        treeNodeId: activeNode.id,
        kindId: activeNode.kindId,
        name: pickedOpt.name,
        optionId: pickedOpt.id,
        customFields: cf,
      });
      setOptionId('');
      setOpen(false);
      return;
    }
    const trimmed = name.trim() || activeNode.name;
    onAdd({
      tempId: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      parentTempId,
      parentNodeId,
      treeNodeId: activeNode.id,
      kindId: activeNode.kindId,
      name: trimmed,
      optionId: null,
      customFields: { ...(activeNode.presetFields ?? {}) },
    });
    setName('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {triggerLabel ? (
          <Button type="button" variant="outline" size="sm" className="h-8 px-2.5 text-xs">
            <Plus data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {triggerLabel}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={c.previewAddFolder}
            aria-label={`${c.previewAddFolder}: ${parent?.name ?? ''}`}
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3">
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-foreground">{c.previewAddFolder}</p>
          <div className="flex flex-col gap-1">
            {allowedChildren.map((child) => {
              const kind = kindsById.get(child.kindId) ?? null;
              return (
                <button
                  key={child.id}
                  type="button"
                  onClick={() => {
                    setPickedNode(child);
                    setOptionId('');
                  }}
                  className={`flex items-center gap-2 rounded-md border px-2 py-1 text-left text-xs ${
                    activeNode.id === child.id
                      ? 'border-primary/60 bg-accent/50 font-medium'
                      : 'border-transparent hover:bg-accent/30'
                  }`}
                >
                  {kind ? (
                    <NodeKindTile icon={kind.icon} color={kind.color} className="size-4 rounded" />
                  ) : null}
                  <span className="truncate">{child.name}</span>
                </button>
              );
            })}
          </div>
          {isListMode ? (
            <Select value={optionId} onValueChange={setOptionId}>
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue placeholder={c.selectOptionPlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper">
                {activeDictItems.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              value={name}
              placeholder={c.rowNamePlaceholder}
              className="h-8 text-xs"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), submit())}
            />
          )}
          <Button type="button" size="sm" disabled={isListMode && !optionId} onClick={submit}>
            {ui.common.add}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
