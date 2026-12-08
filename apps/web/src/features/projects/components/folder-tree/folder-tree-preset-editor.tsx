import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { CustomFieldDefinition, CustomFieldValue, FolderTreeNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';

const t = ui.projectScheme.tree;

/**
 * Редактор предзаданных значений полей (`presetFields`) узла дерева папок (#468):
 * добавленные, но ещё не заполненные поля держит в локальном черновике,
 * записывая в `node.presetFields` только после выбора непустого значения.
 */
export function FolderTreePresetFieldsEditor({
  node,
  kindFields,
  readOnly,
  onPatch,
}: {
  node: FolderTreeNode;
  kindFields: readonly CustomFieldDefinition[];
  readOnly: boolean;
  onPatch: (patch: Partial<FolderTreeNode>) => void;
}) {
  const [draftPresetIds, setDraftPresetIds] = useState<string[]>([]);
  const [prevNodeId, setPrevNodeId] = useState(node.id);
  if (node.id !== prevNodeId) {
    setPrevNodeId(node.id);
    setDraftPresetIds([]);
  }

  const presetEntries = Object.entries(node.presetFields ?? {});
  const shownPresetIds = useMemo(
    () => [
      ...presetEntries.map(([id]) => id),
      ...draftPresetIds.filter(
        (id) => !Object.prototype.hasOwnProperty.call(node.presetFields ?? {}, id),
      ),
    ],
    [presetEntries, draftPresetIds, node.presetFields],
  );
  const availablePresetFields = kindFields.filter(
    (def) => !shownPresetIds.includes(def.id) && def.type !== 'counter',
  );

  const setPresetField = (fieldId: string, value: CustomFieldValue | null) => {
    const next = { ...(node.presetFields ?? {}) };
    if (value === null || value === '') delete next[fieldId];
    else next[fieldId] = value;
    setDraftPresetIds((prev) => prev.filter((id) => id !== fieldId));
    onPatch({ presetFields: next });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <NodeLabel label={t.presetFields} />
        {!readOnly && availablePresetFields.length > 0 ? (
          <Select
            value=""
            onValueChange={(fieldId) =>
              setDraftPresetIds((prev) => (prev.includes(fieldId) ? prev : [...prev, fieldId]))
            }
          >
            <SelectTrigger className="h-8 w-auto gap-1 px-2 text-xs">
              <SelectValue placeholder={t.addPresetField} />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {availablePresetFields.map((def) => (
                <SelectItem key={def.id} value={def.id}>
                  {def.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      {shownPresetIds.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t.presetFieldsEmpty}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {shownPresetIds.map((fieldId) => {
            const value = node.presetFields?.[fieldId];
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
  );
}
