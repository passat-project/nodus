import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
  FormulaValidationIssue,
} from '@nodus/contracts';
import { isEmployeeOnlyCard, isMultipleCustomField, ui } from '@nodus/contracts';
import { validateFormula, type FormulaFieldMeta } from '@nodus/formula-engine';
import { toast } from 'sonner';

import { useNodeKinds } from '../../api/node-kinds.js';
import { useCustomFieldDefinitions } from '../queries.js';
import {
  fieldNameMapOf,
  insertChipAtCaret,
  insertTextAtCaret,
  readTokens,
  removeWordBeforeCaret,
  renderFormulaAstInto,
  wordBeforeCaret,
} from './formula-dom.js';
import { tokensToAst } from './formula-parser.js';
import { formulaSourceGroups, type SourceLeaf } from './formula-sources.js';
import {
  nextChipKey,
  type FormulaChip,
  type FormulaFieldChip,
  type FormulaSystemChip,
} from './formula-text.js';
import { useFormulaDialogs } from './use-formula-aggregate.js';

/**
 * Состояние редактора формулы ТИПА/ВИДА (#632, Р6): формула живёт в слоте
 * формы места (тип процесса, тип проекта, вид папки), а не в записи. Здесь
 * нет чтения/записи ячейки — начальный AST и сохранение приходят от формы
 * места. Связанные записи и цепочка папок запрещены (стоимость на чтении).
 */
export function useTypeFormulaEditor({
  open,
  hostKind,
  targetType,
  targetMultiple = false,
  ownDefinitions,
  initial,
  allowRelated = false,
  allowCurrentUser = false,
  onSave,
  onClose,
}: {
  open: boolean;
  hostKind: FormulaHostKind;
  /** Тип атрибута-ячейки (результат обязан к нему подходить). */
  targetType: CustomFieldType;
  /** Множественный режим атрибута-ячейки (`settings.multiple`, #1748). */
  targetMultiple?: boolean;
  ownDefinitions: readonly CustomFieldDefinition[];
  initial: FormulaNode | null;
  /** Окно перехода: запись уже существует — связанные записи и цепочка
   *  папок легальны (в отличие от формулы типа/вида и окна создания). */
  allowRelated?: boolean;
  /** Разрешён ли источник `Текущий пользователь` (интерактивные окна/ветки/кнопки, #1808). */
  allowCurrentUser?: boolean;
  onSave: (ast: FormulaNode | null) => void;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** Появление contenteditable: Radix Dialog монтирует портал позже эффекта —
   *  без callback-ref и `rootEpoch` при нажатии «Изменить формулу» строка
   *  оставалась пустой (`rootRef.current` был `null` в первом эффекте). */
  const [rootEpoch, setRootEpoch] = useState(0);
  const setRootRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (node) setRootEpoch((value) => value + 1);
  }, []);
  const chipsRef = useRef(new Map<string, FormulaChip>());
  const loadedRef = useRef(false);
  const definitions = useCustomFieldDefinitions();
  const kinds = useNodeKinds();
  const fieldNameByNumber = useMemo(
    () => fieldNameMapOf(definitions.data, ownDefinitions),
    [definitions.data, ownDefinitions],
  );

  const [parse, setParse] = useState<{ ast: FormulaNode | null; error: string | null }>({
    ast: initial,
    error: null,
  });
  const [empty, setEmpty] = useState(initial === null);
  const [issues, setIssues] = useState<FormulaValidationIssue[]>([]);
  const [autocomplete, setAutocomplete] = useState<{
    open: boolean;
    word: string;
    items: CustomFieldDefinition[];
  }>({ open: false, word: '', items: [] });

  const groups = useMemo(
    () =>
      formulaSourceGroups({
        host: { kind: hostKind, id: 'type' },
        ownDefinitions,
        allDefinitions: definitions.data ?? [],
        kinds: kinds.data ?? [],
        hasParent: true,
        hasProject: true,
        typeDefault: !allowRelated,
        allowCurrentUser,
      }),
    [hostKind, ownDefinitions, definitions.data, kinds.data, allowRelated, allowCurrentUser],
  );

  const refresh = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const tokens = readTokens(root, chipsRef.current);
    setParse(tokensToAst(tokens));
    setEmpty(tokens.every((token) => token.type === 'text' && token.text.trim().length === 0));
  }, []);

  const {
    aggregateDialog,
    openAggregateEditor,
    openNewAggregate,
    closeAggregateDialog,
    applyAggregate,
    lookupDialog,
    openLookupEditor,
    openNewLookup,
    closeLookupDialog,
    applyLookup,
  } = useFormulaDialogs({ rootRef, chipsRef, refresh });

  const setDom = useCallback(
    (ast: FormulaNode | null): boolean => {
      const root = rootRef.current;
      if (!root) return false;
      const count = renderFormulaAstInto(
        root,
        ast,
        chipsRef.current,
        openAggregateEditor,
        fieldNameByNumber,
        openLookupEditor,
      );
      setParse({ ast, error: null });
      setEmpty(count === 0);
      setIssues([]);
      return true;
    },
    [openAggregateEditor, openLookupEditor, fieldNameByNumber],
  );

  useEffect(() => {
    if (!open) {
      loadedRef.current = false;
      return;
    }
    if (loadedRef.current) return;
    if (!setDom(initial)) return;
    loadedRef.current = true;
  }, [open, initial, setDom, rootEpoch]);

  useEffect(() => {
    if (!parse.ast) {
      setIssues([]);
      return;
    }
    const meta = {
      byNumber: new Map<number, FormulaFieldMeta>(
        (definitions.data ?? []).map((entry) => [
          entry.number,
          {
            number: entry.number,
            type: entry.type,
            ...(isMultipleCustomField(entry) ? { multiple: true } : {}),
            ...(entry.bindings.employeeCard ? { employeeCard: true } : {}),
            ...(isEmployeeOnlyCard(entry) ? { employeeOnly: true } : {}),
            dictionaryId: entry.settings.dictionaryId ?? null,
          },
        ]),
      ),
    };
    const result = validateFormula(parse.ast, {
      hostKind,
      meta,
      targetFieldType: targetType,
      ...(targetMultiple ? { targetFieldMultiple: true } : {}),
      typeDefault: !allowRelated,
      allowCurrentUser,
    });
    setIssues(result.issues.filter((issue) => issue.blocking));
  }, [
    parse.ast,
    hostKind,
    targetType,
    targetMultiple,
    definitions.data,
    allowRelated,
    allowCurrentUser,
  ]);

  const insertChip = (chip: FormulaChip) => {
    const root = rootRef.current;
    if (!root) return;
    insertChipAtCaret(root, chip, chipsRef.current, openAggregateEditor, openLookupEditor);
    refresh();
  };

  const insertField = (leaf: SourceLeaf) => {
    if (leaf.system) {
      const chip: FormulaSystemChip = {
        type: 'system',
        key: nextChipKey(),
        entity: leaf.system.entity,
        fieldKey: leaf.system.key,
        source: leaf.source,
      };
      insertChip(chip);
      return;
    }
    if (!leaf.definition) return;
    const chip: FormulaFieldChip = {
      type: 'field',
      key: nextChipKey(),
      number: leaf.definition.number,
      name: leaf.definition.name,
      source: leaf.source,
    };
    insertChip(chip);
  };

  const closeAutocomplete = () => setAutocomplete({ open: false, word: '', items: [] });

  const insertText = (text: string) => {
    const root = rootRef.current;
    if (!root) return;
    insertTextAtCaret(root, text);
    refresh();
  };

  const updateAutocomplete = () => {
    const root = rootRef.current;
    if (!root) return;
    const word = wordBeforeCaret(root);
    if (word.length < 1) {
      setAutocomplete({ open: false, word: '', items: [] });
      return;
    }
    const items = ownDefinitions
      .filter((entry) => entry.name.toLowerCase().includes(word.toLowerCase()))
      .slice(0, 8);
    setAutocomplete({ open: items.length > 0, word, items });
  };

  const applyAutocomplete = (entry: CustomFieldDefinition) => {
    const root = rootRef.current;
    if (root) removeWordBeforeCaret(root, autocomplete.word.length);
    insertChip({
      type: 'field',
      key: nextChipKey(),
      number: entry.number,
      name: entry.name,
      source: { kind: 'self' },
    });
    setAutocomplete({ open: false, word: '', items: [] });
  };

  const handleInput = () => {
    refresh();
    updateAutocomplete();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Строка однострочная: Enter не создаёт перенос ни при открытом, ни при
    // закрытом автодополнении (contenteditable иначе плодит пустые строки).
    if (event.key === 'Enter') {
      event.preventDefault();
      if (autocomplete.open && autocomplete.items[0]) {
        applyAutocomplete(autocomplete.items[0]);
      }
      return;
    }
    if (!autocomplete.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAutocomplete();
    }
  };

  const handleSave = () => {
    if (parse.error) {
      toast.error(parse.error);
      return;
    }
    if (issues.length > 0) {
      toast.error(ui.formulas.editor.saveError);
      return;
    }
    onSave(parse.ast);
    toast.success(ui.formulas.typeFormula.saved);
    onClose();
  };

  const handleRemove = () => {
    onSave(null);
    toast.success(ui.formulas.typeFormula.saved);
    onClose();
  };

  return {
    rootRef: setRootRef,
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
    insertAggregate: applyAggregate,
    lookupDialog,
    openNewLookup,
    closeLookupDialog,
    applyLookup,
    closeAutocomplete,
    autocomplete,
    insertText,
    insertField,
    insertChip,
    applyAutocomplete,
    handleInput,
    handleKeyDown,
    handleSave,
    handleRemove,
  };
}
