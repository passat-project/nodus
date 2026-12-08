import { useMemo } from 'react';
import { Trash2, X } from 'lucide-react';
import type {
  CustomFieldDefinition,
  CustomFieldValue,
  FolderTreeNode,
  FolderTreeNodeMode,
  NodeKind,
} from '@nodus/contracts';
import { bindingsOf, ui } from '@nodus/contracts';

/** Доступные режимы узла дерева папок в стартовой форме (#468). */
const NODE_MODES: readonly FolderTreeNodeMode[] = ['always', 'checkbox', 'rows', 'list_values'];
import { Button } from '@nodus/ui/components/button';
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
import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

const t = ui.projectScheme.tree;

/**
 * Правая панель настроек выбранного узла дерева папок (#468 п.2):
 * название узла, режим в стартовой форме, атрибут-список и ограничения значений
 * (для режима `list_values`), а также заранее заданные значения полей папки.
 */
export function FolderTreeNodeInspector({
  node,
  kind,
  readOnly,
  onPatch,
  onRemove,
  onClose,
}: {
  node: FolderTreeNode;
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
  const selectedListField = listFields.find((def) => def.id === node.listFieldId) ?? null;
  const { data: dictItems = [] } = useDictionaryItems(selectedListField?.dictionary?.code ?? null);
  const activeDictItems = useMemo(() => dictItems.filter((item) => item.isActive), [dictItems]);

  const presetEntries = Object.entries(node.presetFields ?? {});
  const availablePresetFields = kindFields.filter(
    (def) =>
      !Object.prototype.hasOwnProperty.call(node.presetFields ?? {}, def.id) &&
      def.type !== 'counter',
  );

  const toggleAllowedOption = (optionId: string, checked: boolean) => {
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
    const current = node.defaultOptionIds ?? [];
    const next = checked
      ? [...new Set([...current, optionId])]
      : current.filter((id) => id !== optionId);
    onPatch({ defaultOptionIds: next.length > 0 ? next : undefined });
  };

  const setPresetField = (fieldId: string, value: CustomFieldValue | null) => {
    const next = { ...(node.presetFields ?? {}) };
    if (value === null) delete next[fieldId];
    else next[fieldId] = value;
    onPatch({ presetFields: next });
  };

  return (
    <aside className="flex w-64 shrink-0 flex-col border-l border-border/70 bg-muted/20">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {kind ? (
            <NodeKindTile icon={kind.icon} color={kind.color} className="size-6 rounded-md" />
          ) : null}
          <span className="truncate text-sm font-medium text-foreground">
            {t.nodeSettingsTitle}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={ui.common.close}
        >
          <X className="size-4" strokeWidth={1.75} />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <label className="flex flex-col gap-1.5">
          <NodeLabel label={t.nodeName} />
          <Input
            value={node.name}
            disabled={readOnly}
            maxLength={120}
            placeholder={t.nodeNamePlaceholder}
            onChange={(e) => onPatch({ name: e.target.value })}
          />
        </label>

        <div className="flex flex-col gap-1.5">
          <NodeLabel label={t.nodeMode} />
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
            <SelectTrigger className="w-full">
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
          <p className="text-xs text-muted-foreground">{t.modeHints[node.mode]}</p>
        </div>

        {node.mode === 'list_values' ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-col gap-1.5">
              <NodeLabel label={t.listField} />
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
                <SelectTrigger className="w-full">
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
            </div>

            {activeDictItems.length > 0 ? (
              <div className="flex flex-col gap-2">
                <NodeLabel label={t.allowedOptions} />
                <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto pr-1">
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
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <NodeLabel label={t.presetFields} />
            {!readOnly && availablePresetFields.length > 0 ? (
              <Select value="" onValueChange={(fieldId) => setPresetField(fieldId, '')}>
                <SelectTrigger className="h-7 w-auto gap-1 px-2 text-xs">
                  <SelectValue placeholder={t.addPresetField} />
                </SelectTrigger>
                <SelectContent position="popper" className="nokey">
                  {availablePresetFields.map((def: CustomFieldDefinition) => (
                    <SelectItem key={def.id} value={def.id}>
                      {def.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
          {presetEntries.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t.presetFieldsEmpty}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {presetEntries.map(([fieldId, value]) => {
                const def = kindFields.find((d) => d.id === fieldId);
                if (!def) return null;
                return (
                  <div
                    key={fieldId}
                    className="flex flex-col gap-1 rounded-md border border-border/60 p-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">{def.name}</span>
                      {!readOnly ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setPresetField(fieldId, null)}
                          aria-label={t.removeNode}
                        >
                          <X className="size-3" strokeWidth={1.75} />
                        </Button>
                      ) : null}
                    </div>
                    <CustomFieldEditor
                      definition={def}
                      value={value}
                      refs={[]}
                      variant="form"
                      disabled={readOnly}
                      onCommit={(nextVal) => setPresetField(fieldId, nextVal)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {!readOnly ? (
        <div className="flex shrink-0 items-center justify-end border-t border-border/70 px-4 py-2.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-danger"
            onClick={onRemove}
          >
            <Trash2 data-icon="inline-start" className="size-3.5" strokeWidth={1.75} />
            {t.removeNode}
          </Button>
        </div>
      ) : null}
    </aside>
  );
}
