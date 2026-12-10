import { useMemo } from 'react';
import { Trash2 } from 'lucide-react';
import type { FolderTreeNode, FolderTreeNodeMode, NodeKind } from '@nodus/contracts';
import { bindingsOf, ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { PanelDanger, PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SidePanel } from '../../../../shared/ui/panel/side-panel.js';
import { FolderTreePresetFieldsEditor } from './folder-tree-preset-editor.js';

/** Доступные режимы узла дерева папок в стартовой форме (#468). */
const NODE_MODES: readonly FolderTreeNodeMode[] = ['always', 'checkbox', 'rows', 'list_values'];

const t = ui.projectScheme.tree;

/**
 * Правая панель настроек выбранного узла дерева папок (#468 п.2):
 * построена на каноничном `SidePanel` + `panel-kit` (1 в 1 как `StagePanel`),
 * без лишних вложенных рамок и с `PanelDanger` слева внизу без бордера.
 */
export function FolderTreeNodeInspector({
  node,
  kind,
  readOnly,
  onPatch,
  onRemove,
  onClose,
}: {
  node: FolderTreeNode | null;
  kind: NodeKind | null;
  readOnly: boolean;
  onPatch: (patch: Partial<FolderTreeNode>) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const definitionsQuery = useCustomFieldDefinitions('node');
  /** Атрибуты, привязанные к этому типу папки (или все атрибуты папок, если привязок ещё нет). */
  const kindFields = useMemo(() => {
    const all = definitionsQuery.data ?? [];
    if (!kind) return all;
    const bound = all.filter((def) => bindingsOf(def).nodeKindIds.includes(kind.id));
    return bound.length > 0 ? bound : all;
  }, [definitionsQuery.data, kind]);

  const listFields = useMemo(
    () => kindFields.filter((def) => def.type === 'enum' || def.type === 'multienum'),
    [kindFields],
  );
  const selectedListField = node
    ? (listFields.find((def) => def.id === node.listFieldId) ?? null)
    : null;
  const { data: dictItems = [] } = useDictionaryItems(selectedListField?.dictionary?.code ?? null);
  const activeDictItems = useMemo(() => dictItems.filter((item) => item.isActive), [dictItems]);

  const toggleAllowedOption = (optionId: string, checked: boolean) => {
    if (!node) return;
    const current = node.allowedOptionIds ?? activeDictItems.map((i) => i.id);
    const next = checked
      ? [...new Set([...current, optionId])]
      : current.filter((id) => id !== optionId);
    const nextDefault = (node.defaultOptionIds ?? []).filter((id) => next.includes(id));
    onPatch({
      allowedOptionIds: next.length === activeDictItems.length ? undefined : next,
      defaultOptionIds: nextDefault.length > 0 ? nextDefault : undefined,
    });
  };

  const toggleDefaultOption = (optionId: string, checked: boolean) => {
    if (!node) return;
    const current = node.defaultOptionIds ?? [];
    const next = checked
      ? [...new Set([...current, optionId])]
      : current.filter((id) => id !== optionId);
    onPatch({ defaultOptionIds: next.length > 0 ? next : undefined });
  };

  return (
    <SidePanel
      open={node !== null}
      title={t.nodeSettingsTitle}
      leading={
        kind ? (
          <NodeKindTile icon={kind.icon} color={kind.color} className="size-6 rounded-md" />
        ) : null
      }
      onClose={onClose}
    >
      {node ? (
        <>
          <PanelField label={t.nodeName}>
            <Input
              value={node.name}
              disabled={readOnly}
              maxLength={120}
              placeholder={t.nodeNamePlaceholder}
              onChange={(e) => onPatch({ name: e.target.value })}
            />
          </PanelField>

          <PanelField label={t.nodeMode} hint={t.modeHints[node.mode]}>
            <Select
              value={node.mode}
              disabled={readOnly}
              onValueChange={(value) => {
                const mode = value as FolderTreeNodeMode;
                onPatch({
                  mode,
                  ...(mode === 'list_values' && !node.listFieldId && listFields[0]
                    ? { listFieldId: listFields[0].id }
                    : {}),
                });
              }}
            >
              <SelectTrigger className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {NODE_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t.modes[mode]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </PanelField>

          {node.mode === 'list_values' ? (
            <>
              <PanelField label={t.listField}>
                <Select
                  value={node.listFieldId ?? ''}
                  disabled={readOnly}
                  onValueChange={(fieldId) =>
                    onPatch({
                      listFieldId: fieldId,
                      allowedOptionIds: undefined,
                      defaultOptionIds: undefined,
                    })
                  }
                >
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue placeholder={t.listFieldPlaceholder} />
                  </SelectTrigger>
                  <SelectContent position="popper" className="nokey">
                    {listFields.map((def) => (
                      <SelectItem key={def.id} value={def.id}>
                        {def.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PanelField>

              {activeDictItems.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <NodeLabel label={t.allowedOptions} />
                  <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1">
                    {activeDictItems.map((item) => {
                      const allowed =
                        !node.allowedOptionIds || node.allowedOptionIds.includes(item.id);
                      const isDefault = (node.defaultOptionIds ?? []).includes(item.id);
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <label className="flex min-w-0 flex-1 items-center gap-2">
                            <Checkbox
                              checked={allowed}
                              disabled={readOnly}
                              onCheckedChange={(v) => toggleAllowedOption(item.id, v === true)}
                            />
                            <span className="truncate text-foreground">{item.name}</span>
                          </label>
                          {allowed ? (
                            <label
                              className="flex shrink-0 items-center gap-1 text-muted-foreground"
                              title={t.defaultOptions}
                            >
                              <Checkbox
                                checked={isDefault}
                                disabled={readOnly}
                                onCheckedChange={(v) => toggleDefaultOption(item.id, v === true)}
                              />
                              <span>{t.defaultOptions}</span>
                            </label>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          <FolderTreePresetFieldsEditor
            node={node}
            kindFields={kindFields}
            readOnly={readOnly}
            onPatch={onPatch}
          />

          {!readOnly ? (
            <PanelDanger icon={Trash2} onClick={onRemove}>
              {t.removeNode}
            </PanelDanger>
          ) : null}
        </>
      ) : null}
    </SidePanel>
  );
}
