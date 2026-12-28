import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CardKind, PinnedCardTab } from '@nodus/contracts';

import { useUiPrefsStore } from '../../preferences/ui-prefs-store.js';
import {
  activateIn,
  applyAddCustomTab,
  applyRemoveCustomTab,
  pruneHiddenGroups,
  rebuildCardTabsState,
  resyncGroupsFromPrevious,
  toggleTabInGroup,
  type CardTabsWidths,
  type UseCardTabsOptions,
} from './card-tabs-actions.js';
import { createCardTabsState, type CardTabsState } from './card-tabs-model.js';
import {
  groupsFromPref,
  hiddenFromPref,
  isFileTabId,
  prefFromState,
  toggleHiddenTab,
} from './card-tabs-prefs.js';

export type { CardTabsWidths, UseCardTabsOptions };

const EMPTY_CUSTOM_TABS: readonly PinnedCardTab[] = [];

/** Личные вкладки-источники карточки, добавленные пользователем через «+» (#637). */
export function usePersonalCustomTabs(kind: CardKind): readonly PinnedCardTab[] {
  return (
    useUiPrefsStore((state) => state.personal.cardTabs?.[kind]?.customTabs) ?? EMPTY_CUSTOM_TABS
  );
}

/**
 * Состояние областей вкладок карточки (#746) + личные настройки (#745, #637).
 * Восстанавливает порядок/области/активные/ширины/личные вкладки из `personal.cardTabs`,
 * пишет каждое пользовательское изменение оптимистично и бережно пересобирает
 * раскладку при асинхронной подгрузке вкладок типа и файловых вкладок.
 */
export function useCardTabs(options: UseCardTabsOptions) {
  const storedPref = useUiPrefsStore((state) => state.personal.cardTabs?.[options.kind]);
  const setCardTabs = useUiPrefsStore((state) => state.setCardTabs);
  const initialPref = storedPref;
  const stableKey = options.stableTabs.join('|');
  const fileKey = (options.fileTabs ?? []).join('|');

  const [hidden, setHidden] = useState<string[]>(() =>
    hiddenFromPref(initialPref, options.stableTabs),
  );
  const [widths, setWidths] = useState<CardTabsWidths>(() => initialPref?.widths ?? {});
  const [panelOpen, setPanelOpen] = useState<boolean>(() => initialPref?.panelOpen ?? false);
  const [customTabs, setCustomTabs] = useState<PinnedCardTab[]>(
    () => initialPref?.customTabs ?? [],
  );
  const [state, setState] = useState<CardTabsState>(() =>
    rebuildCardTabsState(initialPref, options, hiddenFromPref(initialPref, options.stableTabs)),
  );
  const [resetFor, setResetFor] = useState(options.resetKey);
  // Флаг ручной правки в текущей сессии: пока его нет, при асинхронном приходе
  // `defaultTabs` пересобираем от `storedPref` или `defaultGroups`, сохраняя область и порядок.
  const userEditedRef = useRef(false);
  const stableKeyRef = useRef(stableKey);
  const fileKeyRef = useRef(fileKey);
  const appliedStoredPrefRef = useRef<string>(initialPref ? JSON.stringify(initialPref) : '');

  // Смена сущности в той же карточке (#1887): сбрасываем состояние движка
  // синхронно в рендере, как при перемонтировании карточки (без кадра со
  // старой активной вкладкой/ширинами прошлого письма).
  if (resetFor !== options.resetKey) {
    setResetFor(options.resetKey);
    const nextHidden = hiddenFromPref(storedPref, options.stableTabs);
    setHidden(nextHidden);
    setWidths(storedPref?.widths ?? {});
    setPanelOpen(storedPref?.panelOpen ?? false);
    setCustomTabs(storedPref?.customTabs ?? []);
    setState(rebuildCardTabsState(storedPref, options, nextHidden));
    userEditedRef.current = false;
    stableKeyRef.current = stableKey;
    fileKeyRef.current = fileKey;
    appliedStoredPrefRef.current = storedPref ? JSON.stringify(storedPref) : '';
  }

  useEffect(() => {
    if (stableKeyRef.current === stableKey) return;
    stableKeyRef.current = stableKey;
    setState((previous) =>
      !userEditedRef.current
        ? rebuildCardTabsState(storedPref, options, hidden, previous)
        : resyncGroupsFromPrevious(previous, options, { hidden, widths, panelOpen, customTabs }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- стабильный состав
  }, [stableKey]);

  useEffect(() => {
    if (fileKeyRef.current === fileKey) return;
    fileKeyRef.current = fileKey;
    setState((previous) =>
      resyncGroupsFromPrevious(
        previous,
        options,
        { hidden, widths, panelOpen, customTabs },
        options.requestedActive,
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- файловый состав
  }, [fileKey]);

  useEffect(() => {
    const requested = options.requestedActive;
    if (!requested || !isFileTabId(requested)) return;
    setState((previous) =>
      previous.groups.some((group) => group.tabs.includes(requested))
        ? activateIn(previous, requested)
        : previous,
    );
  }, [options.requestedActive]);

  // Внешнее обновление `storedPref` (гидратация с сервера, другой таб): реагируем
  // только на реально изменившийся JSON через ref, чтобы закрытие файла не зацикливало рендер.
  const currentPrefKey = useMemo(() => {
    const pref = prefFromState(state, { hidden, widths, panelOpen, customTabs });
    return pref ? JSON.stringify(pref) : '';
  }, [customTabs, hidden, panelOpen, state, widths]);
  useEffect(() => {
    if (!storedPref) {
      appliedStoredPrefRef.current = '';
      return;
    }
    const storedKey = JSON.stringify(storedPref);
    if (storedKey === appliedStoredPrefRef.current) return;
    appliedStoredPrefRef.current = storedKey;
    if (storedKey === currentPrefKey) return;
    const nextHidden = hiddenFromPref(storedPref, options.stableTabs);
    setHidden(nextHidden);
    setWidths(storedPref.widths ?? {});
    setPanelOpen(Boolean(storedPref.panelOpen));
    setCustomTabs(storedPref.customTabs ?? []);
    setState((previous) => {
      const groups = groupsFromPref(storedPref, {
        stableTabs: options.stableTabs,
        fileTabs: options.fileTabs ?? [],
        hidden: nextHidden,
        defaultGroups: options.defaultGroups,
      });
      return createCardTabsState(groups, {
        activeTab:
          options.requestedActive && isFileTabId(options.requestedActive)
            ? options.requestedActive
            : undefined,
        visited: Object.keys(previous.visited),
        focusGroupId: previous.focusGroupId,
      });
    });
  }, [
    currentPrefKey,
    options.defaultActive,
    options.defaultGroups,
    options.fileTabs,
    options.requestedActive,
    options.stableTabs,
    storedPref,
  ]);

  const persist = useCallback(
    (
      nextState: CardTabsState,
      nextHidden: string[],
      nextWidths: CardTabsWidths,
      nextPanelOpen: boolean,
      nextCustomTabs: readonly PinnedCardTab[] = customTabs,
    ) => {
      userEditedRef.current = true;
      const pref = prefFromState(nextState, {
        hidden: nextHidden,
        widths: nextWidths,
        panelOpen: nextPanelOpen,
        customTabs: nextCustomTabs,
      });
      if (pref) {
        appliedStoredPrefRef.current = JSON.stringify(pref);
        setCardTabs(options.kind, pref);
      }
    },
    [customTabs, options.kind, setCardTabs],
  );

  const updateState = useCallback(
    (next: CardTabsState) => {
      const nextWidths =
        next.groups.length === 1 && widths.groups?.length
          ? { ...widths, groups: undefined }
          : widths;
      setState(next);
      if (nextWidths !== widths) setWidths(nextWidths);
      persist(next, hidden, nextWidths, panelOpen);
    },
    [hidden, panelOpen, persist, widths],
  );

  const activate = useCallback(
    (tabId: string) => {
      const next = activateIn(state, tabId);
      if (next !== state) updateState(next);
    },
    [state, updateState],
  );

  const splitIntoTwo = useCallback(
    (next: CardTabsState, areaWidth: number) => {
      const total = Math.round(areaWidth);
      if (next.groups.length < 2 || total <= 0) return updateState(next);
      const left = Math.round(total / 2);
      const nextWidths: CardTabsWidths = { ...widths, groups: [left, Math.max(0, total - left)] };
      setState(next);
      setWidths(nextWidths);
      persist(next, hidden, nextWidths, panelOpen);
    },
    [hidden, panelOpen, persist, updateState, widths],
  );

  const setGroupWidths = useCallback(
    (groups: number[]) => {
      const next = { ...widths, groups: groups.map((value) => Math.max(0, Math.round(value))) };
      setWidths(next);
      persist(state, hidden, next, panelOpen);
    },
    [hidden, panelOpen, persist, state, widths],
  );

  const setDataWidth = useCallback(
    (data: number | undefined) => {
      const next = {
        ...widths,
        data: data === undefined ? undefined : Math.max(0, Math.round(data)),
      };
      setWidths(next);
      persist(state, hidden, next, panelOpen);
    },
    [hidden, panelOpen, persist, state, widths],
  );

  const setPanelOpenPersisted = useCallback(
    (open: boolean) => {
      setPanelOpen(open);
      persist(state, hidden, widths, open);
    },
    [hidden, persist, state, widths],
  );

  const toggleHidden = useCallback(
    (tabId: string) => {
      const nextHidden = toggleHiddenTab(hidden, tabId, options.stableTabs);
      if (
        nextHidden.length === hidden.length &&
        nextHidden.every((id, index) => id === hidden[index])
      ) {
        return;
      }
      setHidden(nextHidden);
      setState((previous) => {
        const next = resyncGroupsFromPrevious(previous, options, {
          hidden: nextHidden,
          widths,
          panelOpen,
          customTabs,
        });
        persist(next, nextHidden, widths, panelOpen);
        return next;
      });
    },
    [customTabs, hidden, options, panelOpen, persist, widths],
  );

  const toggleInGroup = useCallback(
    (groupId: string, tabId: string) => {
      const next = toggleTabInGroup(state, hidden, groupId, tabId);
      if (!next) return;
      const nextState = createCardTabsState(next.groups, {
        visited: [...Object.keys(state.visited), tabId],
        focusGroupId: groupId,
      });
      setHidden(next.hidden);
      setState(nextState);
      persist(nextState, next.hidden, widths, panelOpen);
    },
    [hidden, panelOpen, persist, state, widths],
  );

  const addCustomTab = useCallback(
    (tab: PinnedCardTab, groupId?: string) => {
      const applied = applyAddCustomTab(state, customTabs, hidden, tab, groupId);
      setCustomTabs(applied.customTabs);
      setHidden(applied.hidden);
      setState(applied.state);
      persist(applied.state, applied.hidden, widths, panelOpen, applied.customTabs);
    },
    [customTabs, hidden, panelOpen, persist, state, widths],
  );

  const removeCustomTab = useCallback(
    (runtimeTabId: string) => {
      const applied = applyRemoveCustomTab(
        state,
        customTabs,
        hidden,
        widths,
        options.stableTabs,
        runtimeTabId,
      );
      if (!applied) return;
      setCustomTabs(applied.customTabs);
      setHidden(applied.hidden);
      if (applied.widths !== widths) setWidths(applied.widths);
      setState(applied.state);
      persist(applied.state, applied.hidden, applied.widths, panelOpen, applied.customTabs);
    },
    [customTabs, hidden, options.stableTabs, panelOpen, persist, state, widths],
  );

  const visibleTabs = useMemo(
    () => [...options.stableTabs.filter((id) => !hidden.includes(id)), ...(options.fileTabs ?? [])],
    [hidden, options.fileTabs, options.stableTabs],
  );

  useEffect(() => {
    setState((previous) => pruneHiddenGroups(previous, hidden, visibleTabs));
  }, [hidden, visibleTabs]);

  return {
    state,
    setState: updateState,
    activate,
    splitIntoTwo,
    hidden,
    toggleHidden,
    toggleInGroup,
    visibleTabs,
    widths,
    setGroupWidths,
    setDataWidth,
    panelOpen,
    setPanelOpen: setPanelOpenPersisted,
    customTabs,
    addCustomTab,
    removeCustomTab,
    pref: storedPref,
  };
}
