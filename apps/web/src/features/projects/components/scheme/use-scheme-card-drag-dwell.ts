import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { XYPosition } from '@xyflow/react';
import type { ProjectSchemeDocument } from '@nodus/contracts';

import { inspectCardDragState, type CardReparentIntent } from './scheme-area-geometry.js';

/** Небольшая пауза удержания карточки над папкой, чтобы папка приняла её внутрь, мс (#1377). */
export const CARD_ENTER_AREA_DWELL_MS = 350;
/** Ощутимая пауза удержания карточки за границей папки, чтобы вынести её наружу без случайных вылетов, мс (#1377). */
export const CARD_LEAVE_AREA_DWELL_MS = 650;

/**
 * Контроллер пауз-задержек и ощутимых границ при перетаскивании карточек между папками (#1377):
 * - свободная карточка входит в папку только после короткой паузы (`350 мс`) над ней,
 *   поэтому пронос мимо папок не «приклеивает» её случайно;
 * - карточка внутри папки упирается в границу при попытке вытянуть её наружу и отпускается
 *   только после осознанной паузы снаружи (`650 мс`); при раннем отпускании возвращается в контур.
 */
export function useSchemeCardDragDwell(params: {
  scheme: ProjectSchemeDocument;
  drag: { id: string; position: XYPosition } | null;
  firedCardIds?: ReadonlySet<string>;
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
}) {
  const { scheme, drag, firedCardIds, expandedCardIds, stageCountByTypeId } = params;
  const [armedEnterAreaId, setArmedEnterAreaId] = useState<string | null>(null);
  const [armedDetachAreaId, setArmedDetachAreaId] = useState<string | null>(null);

  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEnterRef = useRef<string | null>(null);
  const pendingLeaveRef = useRef<string | null>(null);

  const armedEnterRef = useRef<string | null>(null);
  const armedDetachRef = useRef<string | null>(null);
  armedEnterRef.current = armedEnterAreaId;
  armedDetachRef.current = armedDetachAreaId;

  const inspection = useMemo(
    () =>
      inspectCardDragState({
        scheme,
        drag,
        firedCardIds,
        expandedCardIds,
        stageCountByTypeId,
      }),
    [scheme, drag, firedCardIds, expandedCardIds, stageCountByTypeId],
  );

  const inspectionRef = useRef(inspection);
  inspectionRef.current = inspection;

  const clearTimers = useCallback(() => {
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    pendingEnterRef.current = null;
    pendingLeaveRef.current = null;
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  // Отслеживаем паузу выхода из собственной папки (`CARD_LEAVE_AREA_DWELL_MS`).
  const wantLeaveAreaId =
    inspection && inspection.currentAreaId && inspection.outsideOwnArea
      ? inspection.currentAreaId
      : null;

  useEffect(() => {
    if (!wantLeaveAreaId) {
      if (leaveTimerRef.current !== null) {
        clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      pendingLeaveRef.current = null;
      if (armedDetachRef.current !== null) {
        armedDetachRef.current = null;
        setArmedDetachAreaId(null);
      }
      return;
    }
    if (armedDetachRef.current === wantLeaveAreaId || pendingLeaveRef.current === wantLeaveAreaId) {
      return;
    }
    if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current);
    pendingLeaveRef.current = wantLeaveAreaId;
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      pendingLeaveRef.current = null;
      armedDetachRef.current = wantLeaveAreaId;
      setArmedDetachAreaId(wantLeaveAreaId);
    }, CARD_LEAVE_AREA_DWELL_MS);
  }, [wantLeaveAreaId]);

  // Вход в целевую папку разрешён либо для свободной карточки, либо после открепления от своей папки.
  const canEnterTarget =
    inspection !== null &&
    inspection.overTargetAreaId !== null &&
    (inspection.currentAreaId === null || armedDetachAreaId === inspection.currentAreaId);
  const wantEnterAreaId = canEnterTarget ? inspection.overTargetAreaId : null;

  useEffect(() => {
    if (!wantEnterAreaId) {
      if (enterTimerRef.current !== null) {
        clearTimeout(enterTimerRef.current);
        enterTimerRef.current = null;
      }
      pendingEnterRef.current = null;
      if (armedEnterRef.current !== null) {
        armedEnterRef.current = null;
        setArmedEnterAreaId(null);
      }
      return;
    }
    if (armedEnterRef.current === wantEnterAreaId || pendingEnterRef.current === wantEnterAreaId) {
      return;
    }
    if (enterTimerRef.current !== null) clearTimeout(enterTimerRef.current);
    pendingEnterRef.current = wantEnterAreaId;
    enterTimerRef.current = setTimeout(() => {
      enterTimerRef.current = null;
      pendingEnterRef.current = null;
      armedEnterRef.current = wantEnterAreaId;
      setArmedEnterAreaId(wantEnterAreaId);
    }, CARD_ENTER_AREA_DWELL_MS);
  }, [wantEnterAreaId]);

  // Пока карточка упирается в границу своей папки (пауза выхода ещё не истекла) — визуально держим её у стенки.
  const holdingBoundary = Boolean(
    inspection?.currentAreaId &&
    inspection.outsideOwnArea &&
    armedDetachAreaId !== inspection.currentAreaId,
  );
  const effectiveDrag =
    drag && holdingBoundary && inspection?.wallTugPosition
      ? { id: drag.id, position: inspection.wallTugPosition }
      : drag;

  /**
   * Возвращает финальное намерение репарентинга и скорректированную позицию в момент
   * отпускания узла (`onNodeDragStop`), одновременно сбрасывая таймеры пауз.
   */
  const consumeDropOutcome = useCallback(
    (
      nodeId: string,
      pos: XYPosition,
    ): { position: XYPosition; reparentIntent?: CardReparentIntent } => {
      const enterId = armedEnterRef.current;
      const detachId = armedDetachRef.current;
      const snap = inspectionRef.current;
      clearTimers();
      armedEnterRef.current = null;
      armedDetachRef.current = null;
      setArmedEnterAreaId(null);
      setArmedDetachAreaId(null);

      if (!nodeId.startsWith('card:')) return { position: pos };
      if (enterId) {
        return { position: pos, reparentIntent: { kind: 'enter', areaId: enterId } };
      }
      if (detachId) {
        return { position: pos, reparentIntent: { kind: 'detach' } };
      }
      // Отпустили до завершения паузы выхода — возвращаем карточку в безопасный контур своей папки.
      if (snap?.cardId === nodeId.slice(5) && snap.outsideOwnArea && snap.innerReturnPosition) {
        return { position: snap.innerReturnPosition, reparentIntent: { kind: 'stay' } };
      }
      return { position: pos, reparentIntent: { kind: 'stay' } };
    },
    [clearTimers],
  );

  return {
    effectiveDrag,
    dropTargetAreaId: armedEnterAreaId,
    detachHoldingAreaId: holdingBoundary ? (inspection?.currentAreaId ?? null) : null,
    detachReadyAreaId: armedDetachAreaId,
    consumeDropOutcome,
  };
}
