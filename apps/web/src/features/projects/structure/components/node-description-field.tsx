import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { NODE_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { RichTextEditor } from '../../../../shared/rich-text/rich-text-editor.js';
import { RichTextView } from '../../../../shared/rich-text/rich-text-view.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';

/**
 * Системное описание папки структуры в правой панели «Свойства папки» (#2068):
 * эталон `TaskDescription` — клик по тексту открывает rich-text редактор,
 * `Ctrl+Enter` сохраняет, `Esc` отменяет (сигнализирует родителю, чтобы capture-Esc
 * панели не закрыл саму панель свойств).
 */
export function NodeDescriptionField({
  nodeId,
  description,
  canEdit,
  cancelSignal,
  onSave,
  onEditingChange,
}: {
  nodeId: string;
  description: string;
  canEdit: boolean;
  /** Монотонный счётчик отмены из capture-Esc панели свойств (#2068). */
  cancelSignal: number;
  onSave: (nextDescription: string) => void;
  onEditingChange: (editing: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  // Смена выбранной папки или внешний сигнал отмены Esc сбрасывает черновик.
  useEffect(() => {
    setDraft(null);
  }, [nodeId, cancelSignal]);

  const isEditing = draft !== null;
  useEffect(() => {
    onEditingChange(isEditing);
    return () => onEditingChange(false);
  }, [isEditing, onEditingChange]);

  // Без права правки пустое описание не показываем («нет данных — нет заглушки»).
  if (!description && !canEdit && draft === null) return null;

  function commit() {
    if (draft === null) return;
    const value = draft.trim();
    setDraft(null);
    if (value !== description) {
      onSave(value);
    }
  }

  return (
    <PanelField label={ui.structure.nodeDescription}>
      {draft !== null ? (
        <div className="flex flex-col gap-2">
          <RichTextEditor
            autoFocus
            value={draft}
            maxLength={NODE_LIMITS.descriptionLength}
            onChange={setDraft}
            onSubmitShortcut={commit}
            onCancelShortcut={() => setDraft(null)}
            placeholder={ui.structure.nodeDescriptionPlaceholder}
            ariaLabel={ui.structure.nodeDescription}
            minHeightClass="min-h-24"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="default"
              onClick={commit}
              disabled={draft.length > NODE_LIMITS.descriptionLength}
            >
              {ui.common.save}
            </Button>
            <Button type="button" size="default" variant="ghost" onClick={() => setDraft(null)}>
              {ui.common.cancel}
            </Button>
          </div>
        </div>
      ) : !description ? (
        <button
          type="button"
          onClick={() => setDraft('')}
          className="-mx-1 flex items-center gap-1.5 rounded-md px-1 py-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-3 shrink-0" strokeWidth={1.75} />
          <span>{ui.structure.nodeDescriptionPlaceholder}</span>
        </button>
      ) : canEdit ? (
        <div
          role="button"
          tabIndex={0}
          title={ui.tasks.descriptionEdit}
          onClick={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            if (e.target instanceof Element && e.target.closest('a, button')) return;
            setDraft(description);
          }}
          onKeyDown={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            if (e.key !== 'Enter') return;
            if (e.target instanceof Element && e.target.closest('a, button')) return;
            setDraft(description);
          }}
          className="-mx-2 cursor-text rounded-md px-2 py-1 text-sm text-foreground/90 transition-colors hover:bg-accent/40"
        >
          <RichTextView markdown={description} density="card" />
        </div>
      ) : (
        <div className="text-sm text-foreground/90">
          <RichTextView markdown={description} density="card" />
        </div>
      )}
    </PanelField>
  );
}
