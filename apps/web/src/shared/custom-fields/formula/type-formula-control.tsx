import { useState } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaEntity,
  FormulaHostKind,
  FormulaNode,
} from '@nodus/contracts';
import { formulaToText, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { TypeFormulaDialog } from './type-formula-dialog.js';

/**
 * Блок «Формула» в настройках места (#632, Р6): формула типа/вида у слота
 * формы. Показывает заданную формулу текстом и открывает конструктор.
 * Значение считается у всех записей места, пока у записи нет своего.
 */
export function TypeFormulaControl({
  hostKind,
  definition,
  targetType,
  targetMultiple,
  label,
  ownDefinitions,
  value,
  readOnly,
  allowRelated = false,
  allowCurrentUser = false,
  removable = true,
  dialogTitle,
  dialogHint,
  dialogPreviewHint,
  onChange,
}: {
  hostKind: FormulaHostKind;
  /** Атрибут-ячейка (если слот — атрибут); у системного поля null. */
  definition?: CustomFieldDefinition;
  /** Тип результата системного поля окна (когда определения нет). */
  targetType?: CustomFieldType;
  /** Множественный режим системного слота окна (#1748). */
  targetMultiple?: boolean;
  /** Подпись слота, если определения нет. */
  label?: string;
  /** Атрибуты места — палитра «Свои поля» конструктора. */
  ownDefinitions: readonly CustomFieldDefinition[];
  value: FormulaNode | null;
  readOnly: boolean;
  allowRelated?: boolean;
  /** Разрешён ли источник `Текущий пользователь` (интерактивные окна/ветки/кнопки, #1808). */
  allowCurrentUser?: boolean;
  /** «Убрать формулу»: у правил маршрута (условие, проверка) формула — само
   *  правило, его удаляет карточка — кнопка была бы пустышкой (#1076). */
  removable?: boolean;
  /** Переопределение заголовка диалога (для условий веток/правил, не формул ячеек). */
  dialogTitle?: string;
  /** Переопределение плашки-пояснения в диалоге конструктора. */
  dialogHint?: string;
  /** Переопределение текста предпросмотра в строке формулы. */
  dialogPreviewHint?: string;
  onChange: (formula: FormulaNode | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const labelOf = (number: number, fallback?: string) =>
    ownDefinitions.find((entry) => entry.number === number)?.name ?? fallback ?? `#${number}`;
  const systemLabelOf = (entity: FormulaEntity, key: string): string | undefined => {
    const group = ui.formulas.systemFields[entity] as Record<string, string> | undefined;
    return group?.[key];
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={readOnly}
          onClick={() => setOpen(true)}
        >
          {value ? ui.formulas.typeFormula.edit : ui.formulas.typeFormula.set}
        </Button>
        {value && !readOnly && removable ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            {ui.formulas.typeFormula.remove}
          </Button>
        ) : null}
      </div>
      {value ? (
        <p className="min-w-0 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs break-words text-foreground">
          {formulaToText(value, labelOf, systemLabelOf)}
        </p>
      ) : (
        <p className="min-w-0 text-xs break-words text-muted-foreground">
          {ui.formulas.typeFormula.none}
        </p>
      )}
      {open ? (
        <TypeFormulaDialog
          open={open}
          hostKind={hostKind}
          {...(definition ? { definition } : {})}
          {...(targetType ? { targetType } : {})}
          {...(targetMultiple ? { targetMultiple: true } : {})}
          {...(label ? { label } : {})}
          {...(dialogTitle ? { dialogTitle } : {})}
          {...(dialogHint ? { dialogHint } : {})}
          {...(dialogPreviewHint ? { dialogPreviewHint } : {})}
          ownDefinitions={ownDefinitions}
          initial={value}
          allowRelated={allowRelated}
          allowCurrentUser={allowCurrentUser}
          onSave={onChange}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
