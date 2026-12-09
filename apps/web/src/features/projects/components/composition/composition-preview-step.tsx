import { useState } from 'react';
import { Plus, X } from 'lucide-react';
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
 * Шаг 2 элемента «Состав проекта» (#468 п.6, 8):
 * показывает разросшееся дерево итоговых папок, помечает существующие бейджем «уже есть»,
 * позволяет точечно убрать папку в отдельной ветке или добавить разрешённую папку.
 */
export function CompositionPreviewStep({
  folderTree,
  kindsById,
  nodeFieldDefs = [],
  preview,
  disabled,
  onRemove,
  onAddExtra,
}: {
  folderTree: ProjectFolderTree;
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs?: readonly CustomFieldDefinition[];
  preview: readonly PreviewFolderItem[];
  disabled: boolean;
  onRemove: (tempId: string) => void;
  onAddExtra: (extra: CompositionExtraFolder) => void;
}) {
  if (preview.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-xs text-muted-foreground">
        {c.previewEmpty}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {preview.map((item) => {
        const kind = kindsById.get(item.kindId) ?? null;
        const allowedChildren = allowedChildTreeNodes(folderTree, item.treeNodeId).filter(
          (n) => n.mode !== 'always',
        );
        return (
          <div
            key={item.tempId}
            style={{ paddingLeft: `${item.depth * 14 + 6}px` }}
            className="group flex items-center gap-1.5 rounded-md py-1 pr-1.5 text-xs transition-colors hover:bg-accent/50"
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
            {item.alreadyExists ? <NodeChip tone="muted">{c.previewAlreadyExists}</NodeChip> : null}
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
                className="size-5 text-muted-foreground opacity-60 hover:text-danger group-hover:opacity-100"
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
  );
}

/** Поповер точечного добавления разрешённой папки в конкретную ветку предпросмотра.
 *  Для узлов `list_values` предлагает выбор активного значения справочника с установкой `optionId` (#468). */
function AddExtraFolderPopover({
  parent,
  allowedChildren,
  kindsById,
  nodeFieldDefs,
  onAdd,
}: {
  parent: PreviewFolderItem;
  allowedChildren: readonly FolderTreeNode[];
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  onAdd: (extra: CompositionExtraFolder) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pickedNode, setPickedNode] = useState<FolderTreeNode>(allowedChildren[0]!);
  const [name, setName] = useState('');
  const [optionId, setOptionId] = useState('');

  const listDef =
    pickedNode.mode === 'list_values' && pickedNode.listFieldId
      ? (nodeFieldDefs.find((d) => d.id === pickedNode.listFieldId) ?? null)
      : null;
  const { data: dictItems = [] } = useDictionaryItems(listDef?.dictionary?.code ?? null);
  const allowedOptSet = pickedNode.allowedOptionIds ? new Set(pickedNode.allowedOptionIds) : null;
  const activeDictItems = dictItems.filter(
    (item) => item.isActive && (!allowedOptSet || allowedOptSet.has(item.id)),
  );
  const isListMode = pickedNode.mode === 'list_values' && Boolean(pickedNode.listFieldId);

  const submit = () => {
    if (isListMode) {
      const pickedOpt = activeDictItems.find((i) => i.id === optionId);
      if (!pickedOpt) return;
      const cf: CustomFieldValues = {
        ...(pickedNode.presetFields ?? {}),
        [pickedNode.listFieldId!]: pickedOpt.id,
      };
      onAdd({
        tempId: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        parentTempId: parent.existingNodeId ? null : parent.tempId,
        parentNodeId: parent.existingNodeId,
        treeNodeId: pickedNode.id,
        kindId: pickedNode.kindId,
        name: pickedOpt.name,
        optionId: pickedOpt.id,
        customFields: cf,
      });
      setOptionId('');
      setOpen(false);
      return;
    }
    const trimmed = name.trim() || pickedNode.name;
    onAdd({
      tempId: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      parentTempId: parent.existingNodeId ? null : parent.tempId,
      parentNodeId: parent.existingNodeId,
      treeNodeId: pickedNode.id,
      kindId: pickedNode.kindId,
      name: trimmed,
      optionId: null,
      customFields: { ...(pickedNode.presetFields ?? {}) },
    });
    setName('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={c.previewAddFolder}
          aria-label={`${c.previewAddFolder}: ${parent.name}`}
        >
          <Plus className="size-4" strokeWidth={1.75} />
        </Button>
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
                    pickedNode.id === child.id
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
