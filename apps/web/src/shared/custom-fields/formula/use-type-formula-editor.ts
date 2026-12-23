import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
  FormulaValidationIssue,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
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
} from './formula-dom.js';
import { tokensToAst } from './formula-parser.js';
import { formulaSourceGroups, type SourceLeaf } from './formula-sources.js';
import { nextChipKey, type FormulaChip } from './formula-text.js';
import {
  findTypeFormulaAutocomplete,
  sourceLeafToChip,
  validateTypeFormulaAst,
} from './type-formula-editor-helpers.js';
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
  selfFieldId,
  targetFieldNumber,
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
  /** Идентификатор самого целевого атрибута (исключается из источников и подсказок). */
  selfFieldId?: string;
  /** Внутренний номер целевого атрибута (для запрета прямой самоссылки). */
  targetFieldNumber?: number;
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
  const safeOwnDefinitions = useMemo(
    () =>
      selfFieldId ? ownDefinitions.filter((entry) => entry.id !== selfFieldId) : ownDefinitions,
    [ownDefinitions, selfFieldId],
  );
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
        ownDefinitions: safeOwnDefinitions,
        allDefinitions: definitions.data ?? [],
        kinds: kinds.data ?? [],
        hasParent: true,
        hasProject: true,
        typeDefault: !allowRelated,
        allowCurrentUser,
      }),
    [hostKind, safeOwnDefinitions, definitions.data, kinds.data, allowRelated, allowCurrentUser],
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
    setIssues(
      validateTypeFormulaAst({
        ast: parse.ast,
        definitions: definitions.data,
        hostKind,
        targetType,
        targetMultiple,
        targetFieldNumber,
        allowRelated,
        allowCurrentUser,
      }),
    );
  }, [
    parse.ast,
    hostKind,
    targetType,
    targetMultiple,
    targetFieldNumber,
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
    const chip = sourceLeafToChip(leaf);
    if (chip) insertChip(chip);
  };

  const closeAutocomplete = () => setAutocomplete({ open: false, word: '', items: [] });

  const insertText = (text: string) => {
    const root = rootRef.current;
    if (!root) return;
    insertTextAtCaret(root, text);
    refresh();
  };

  const updateAutocomplete = () => {
    setAutocomplete(findTypeFormulaAutocomplete(rootRef.current, safeOwnDefinitions));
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
