import { useMemo } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
} from '@nodus/contracts';
import { isMultipleCustomField, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { FormulaAggregateDialog } from './formula-aggregate-dialog.js';
import { FormulaFunctionsPanel } from './formula-functions-panel.js';
import { FormulaLine } from './formula-line.js';
import { FormulaLookupDialog } from './formula-lookup-dialog.js';
import { FormulaPalette } from './formula-palette.js';
import { useTypeFormulaEditor } from './use-type-formula-editor.js';

/**
 * Редактор формулы ТИПА/ВИДА (#632, Р6): та же строка плашек, палитра и
 * функции, что у ячейки, но результат не считается здесь — значение
 * посчитается у записей. Связанные записи и цепочка папок недоступны.
 */
export function TypeFormulaDialog({
  open,
  hostKind,
  definition,
  targetType,
  targetMultiple,
  label,
  ownDefinitions,
  initial,
  allowRelated = false,
  allowCurrentUser = false,
  removable = true,
  dialogTitle,
  dialogHint,
  dialogPreviewHint,
  onSave,
  onClose,
}: {
  open: boolean;
  hostKind: FormulaHostKind;
  /** Атрибут-ячейка (если слот — атрибут); у системного поля null. */
  definition?: CustomFieldDefinition;
  /** Тип результата, если слота-атрибута нет (системное поле окна). */
  targetType?: CustomFieldType;
  /** Множественный режим системного слота, если `definition` не задан (#1748). */
  targetMultiple?: boolean;
  /** Подпись слота в заголовке (когда нет определения). */
  label?: string;
  ownDefinitions: readonly CustomFieldDefinition[];
  initial: FormulaNode | null;
  allowRelated?: boolean;
  /** Разрешён ли источник `Текущий пользователь` (#1808). */
  allowCurrentUser?: boolean;
  /** Показывать ли кнопку «Убрать формулу» в подвале окна (false — для обязательных условий веток/правил). */
  removable?: boolean;
  /** Переопределение заголовка окна (например, для условия ветки старта). */
  dialogTitle?: string;
  /** Переопределение плашки-пояснения сверху окна конструктора. */
  dialogHint?: string;
  /** Переопределение текста результата в строке формулы. */
  dialogPreviewHint?: string;
  onSave: (ast: FormulaNode | null) => void;
  onClose: () => void;
}) {
  const resultType = (definition?.type ?? targetType)!;
  const resultMultiple = definition ? isMultipleCustomField(definition) : Boolean(targetMultiple);
  // Исключаем сам целевой атрибут из списка доступных источников (включая ВПР),
  // чтобы редактор не предлагал прямую самоссылку.
  const availableOwnDefinitions = useMemo(
    () =>
      definition ? ownDefinitions.filter((entry) => entry.id !== definition.id) : ownDefinitions,
    [definition, ownDefinitions],
  );
  const {
    rootRef,
    definitions,
    kinds,
    groups,
    parse,
    empty,
    issues,
    aggregateDialog,
    openNewAggregate,
    closeAggregateDialog,
    applyAggregate,
    lookupDialog,
    openNewLookup,
    closeLookupDialog,
    applyLookup,
    closeAutocomplete,
    autocomplete,
    insertText,
    insertField,
    applyAutocomplete,
    handleInput,
    handleKeyDown,
    handleSave,
    handleRemove,
  } = useTypeFormulaEditor({
    open,
    hostKind,
    targetType: resultType,
    targetMultiple: resultMultiple,
    selfFieldId: definition?.id,
    targetFieldNumber: definition && definition.number > 0 ? definition.number : undefined,
    ownDefinitions: availableOwnDefinitions,
    initial,
    allowRelated,
    allowCurrentUser,
    onSave,
    onClose,
  });

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
        <DialogContent
          className="flex max-h-[min(88vh,36rem)] flex-col gap-4 overflow-hidden sm:max-w-[46rem]"
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
          // Esc при открытом автодополнении гасит только его (Radix слушает
          // документ в capture-фазе — preventDefault из строки не помогает).
          onEscapeKeyDown={(event) => {
            if (!autocomplete.open) return;
            event.preventDefault();
            closeAutocomplete();
          }}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0">{dialogTitle ?? ui.formulas.typeFormula.title}</span>
              <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
                {definition?.name ?? label ?? ''}
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <p className="rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs text-info">
              {dialogHint ?? ui.formulas.typeFormula.hint}
            </p>
            <FormulaLine
              rootRef={rootRef}
              empty={empty}
              error={parse.error}
              resultText={dialogPreviewHint ?? ui.formulas.typeFormula.previewHint}
              resultEmpty={false}
              issues={issues}
              autocomplete={autocomplete}
              onInput={handleInput}
              onKeyDown={handleKeyDown}
              onInsertText={insertText}
              onApplyAutocomplete={applyAutocomplete}
            />
            <div className="grid min-h-[18rem] flex-1 grid-cols-[13rem_minmax(0,1fr)] gap-3">
              <aside className="min-h-0 overflow-hidden rounded-xl bg-muted/60 dark:bg-background/60">
                <FormulaPalette
                  groups={groups}
                  onInsertField={insertField}
                  onInsertAggregate={openNewAggregate}
                />
              </aside>
              <FormulaFunctionsPanel
                onInsertText={insertText}
                onOpenAggregate={() => openNewAggregate(null)}
                onOpenLookup={openNewLookup}
              />
            </div>
          </div>

          <DialogFooter className="items-center gap-2">
            {removable ? (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-danger hover:text-danger"
                disabled={initial === null}
                onClick={handleRemove}
              >
                {ui.formulas.typeFormula.remove}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>
              {ui.formulas.editor.cancel}
            </Button>
            <Button type="button" disabled={!parse.ast} onClick={handleSave}>
              {ui.formulas.typeFormula.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FormulaAggregateDialog
        open={aggregateDialog.open}
        initial={aggregateDialog.initial}
        hostKind={hostKind}
        definitions={definitions.data ?? []}
        kinds={kinds.data ?? []}
        onClose={closeAggregateDialog}
        onApply={applyAggregate}
      />
      {lookupDialog.open ? (
        <FormulaLookupDialog
          open
          initial={lookupDialog.initial}
          ownDefinitions={availableOwnDefinitions}
          allDefinitions={definitions.data ?? []}
          onClose={closeLookupDialog}
          onApply={applyLookup}
        />
      ) : null}
    </>
  );
}
