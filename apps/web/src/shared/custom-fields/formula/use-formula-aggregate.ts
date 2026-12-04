import { useCallback, useRef, useState, type RefObject } from 'react';
import type { FormulaAggregate, FormulaRegistryLookup } from '@nodus/contracts';

import { insertChipAtCaret, replaceChipElement } from './formula-dom.js';
import { nextChipKey, type FormulaChip } from './formula-text.js';

/** Состояние диалога агрегата (#632): открытие на новую плашку из палитры и
 *  на правку существующей (dblclick). Правка заменяет плашку на месте —
 *  иначе формула тихо разрастается второй такой же. */
export interface AggregateDialogState {
  open: boolean;
  initial: FormulaAggregate | null;
  /** Ключ правимой плашки; null — новая плашка из палитры. */
  key: string | null;
}

const CLOSED: AggregateDialogState = { open: false, initial: null, key: null };

export function useFormulaAggregateDialog({
  rootRef,
  chipsRef,
  refresh,
  onMutate,
  onLookupEdit,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  chipsRef: RefObject<Map<string, FormulaChip>>;
  refresh: () => void;
  /** Вызывается при вставке или замене плашки агрегата, чтобы пометить формулу изменённой (PERF-10). */
  onMutate?: () => void;
  onLookupEdit?: (chip: Extract<FormulaChip, { type: 'registry_lookup' }>) => void;
}) {
  const [aggregateDialog, setAggregateDialog] = useState<AggregateDialogState>(CLOSED);

  /** Стабильный колбэк: на нём держится memo `setDom` (перерисовка строки). */
  const openAggregateEditor = useCallback((chip: Extract<FormulaChip, { type: 'aggregate' }>) => {
    setAggregateDialog({ open: true, initial: chip.aggregate, key: chip.key });
  }, []);

  /** Новая плашка из палитры/панели функций (не правка существующей). */
  const openNewAggregate = (initial: FormulaAggregate | null) => {
    setAggregateDialog({ open: true, initial, key: null });
  };

  const closeAggregateDialog = () => setAggregateDialog(CLOSED);

  const applyAggregate = (aggregate: FormulaAggregate) => {
    const root = rootRef.current;
    const key = aggregateDialog.key;
    const chip: FormulaChip = { type: 'aggregate', key: key ?? nextChipKey(), aggregate };
    if (root) {
      const replaced =
        key !== null &&
        replaceChipElement(root, key, chip, chipsRef.current, openAggregateEditor, onLookupEdit);
      if (!replaced) {
        insertChipAtCaret(root, chip, chipsRef.current, openAggregateEditor, onLookupEdit);
      }
      onMutate?.();
      refresh();
    }
    setAggregateDialog(CLOSED);
  };

  return {
    aggregateDialog,
    openAggregateEditor,
    openNewAggregate,
    closeAggregateDialog,
    applyAggregate,
  };
}

/** Состояние диалога ВПР по реестру (#636): вставка новой плашки и правка по dblclick. */
export interface LookupDialogState {
  open: boolean;
  initial: FormulaRegistryLookup | null;
  key: string | null;
}

const CLOSED_LOOKUP: LookupDialogState = { open: false, initial: null, key: null };

export function useFormulaLookupDialog({
  rootRef,
  chipsRef,
  refresh,
  onMutate,
  onAggregateEdit,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  chipsRef: RefObject<Map<string, FormulaChip>>;
  refresh: () => void;
  /** Вызывается при вставке или замене плашки ВПР, чтобы пометить формулу изменённой (PERF-10). */
  onMutate?: () => void;
  onAggregateEdit: (chip: Extract<FormulaChip, { type: 'aggregate' }>) => void;
}) {
  const [lookupDialog, setLookupDialog] = useState<LookupDialogState>(CLOSED_LOOKUP);

  /** Двойной клик по плашке ВПР открывает её на правку на месте. */
  const openLookupEditor = useCallback(
    (chip: Extract<FormulaChip, { type: 'registry_lookup' }>) => {
      setLookupDialog({ open: true, initial: chip.lookup, key: chip.key });
    },
    [],
  );

  const openNewLookup = () => setLookupDialog({ open: true, initial: null, key: null });
  const closeLookupDialog = () => setLookupDialog(CLOSED_LOOKUP);

  const applyLookup = (lookup: FormulaRegistryLookup) => {
    const root = rootRef.current;
    const key = lookupDialog.key;
    const chip: FormulaChip = { type: 'registry_lookup', key: key ?? nextChipKey(), lookup };
    if (root) {
      const replaced =
        key !== null &&
        replaceChipElement(root, key, chip, chipsRef.current, onAggregateEdit, openLookupEditor);
      if (!replaced) {
        insertChipAtCaret(root, chip, chipsRef.current, onAggregateEdit, openLookupEditor);
      }
      onMutate?.();
      refresh();
    }
    setLookupDialog(CLOSED_LOOKUP);
  };

  return {
    lookupDialog,
    openLookupEditor,
    openNewLookup,
    closeLookupDialog,
    applyLookup,
  };
}

/** Объединяет диалоги агрегата и ВПР для редакторов формул (I5). */
export function useFormulaDialogs({
  rootRef,
  chipsRef,
  refresh,
  dirtyRef,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  chipsRef: RefObject<Map<string, FormulaChip>>;
  refresh: () => void;
  /** Флаг несохранённой правки редактора: ставится в `true` при применении агрегата/ВПР (PERF-10). */
  dirtyRef?: RefObject<boolean>;
}) {
  const onMutate = dirtyRef ? () => void (dirtyRef.current = true) : undefined;
  const openLookupRef = useRef<
    ((chip: Extract<FormulaChip, { type: 'registry_lookup' }>) => void) | undefined
  >(undefined);
  const agg = useFormulaAggregateDialog({
    rootRef,
    chipsRef,
    refresh,
    onMutate,
    onLookupEdit: (chip) => openLookupRef.current?.(chip),
  });
  const lkp = useFormulaLookupDialog({
    rootRef,
    chipsRef,
    refresh,
    onMutate,
    onAggregateEdit: agg.openAggregateEditor,
  });
  openLookupRef.current = lkp.openLookupEditor;
  return { ...agg, ...lkp };
}
