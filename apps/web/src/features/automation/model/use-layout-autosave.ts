import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WorkflowDetail, WorkflowLayout } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { workflowKeys } from '../../../shared/workflow/workflow-api.js';
import { saveWorkflowLayout } from '../api/automation-api.js';
import { layoutFingerprint, persistedLayout } from './route-doc-layout.js';
import { useRouteDocStore } from './route-doc-store.js';

/** Тишина после последнего движения до отправки. */
const DEBOUNCE_MS = 600;
/** Защитный потолок проходов цикла отправки на один вызов flush. */
const MAX_FLUSH_PASSES = 5;

/** Изолированное состояние очереди отправки раскладки для одного `workflowId`. */
interface LayoutQueueEntry {
  inFlight: Promise<void> | null;
  queued: boolean;
  fallback: WorkflowLayout | null;
  /** Отпечаток последней успешно отправленной раскладки (гасит повтор при расхождении версий). */
  lastSentFp: string | null;
}

const flushers = new Map<string, () => Promise<void>>();
const queues = new Map<string, LayoutQueueEntry>();

/** Возвращает или создаёт состояние очереди для конкретного маршрута. */
function queueOf(workflowId: string): LayoutQueueEntry {
  let entry = queues.get(workflowId);
  if (!entry) {
    entry = { inFlight: null, queued: false, fallback: null, lastSentFp: null };
    queues.set(workflowId, entry);
  }
  return entry;
}

/** Удаляет пустую запись очереди, чтобы не копить ключи в Map. */
function cleanupQueue(workflowId: string, entry: LayoutQueueEntry): void {
  if (!entry.inFlight && !entry.queued && !entry.fallback && !entry.lastSentFp) {
    if (queues.get(workflowId) === entry) queues.delete(workflowId);
  }
}

/** Отправить несохранённую расстановку сразу — перед публикацией: места уже
 *  стоящих элементов сервер берёт из сохранённой раскладки. */
export function flushLayoutAutosave(workflowId: string): Promise<void> {
  return flushers.get(workflowId)?.() ?? Promise.resolve();
}

/**
 * Автосохранение расстановки холста (#378 ред. 2, вердикт владельца 20.10):
 * перестановка статусов, стрелок и подписей — оформление, а не правка
 * маршрута: без черновика и без новой версии, сразу на сервер (PUT
 * .../layout) после короткой тишины. Уходят места опубликованных элементов,
 * места новых — вместе с их публикацией. Состояние очереди изолировано по
 * `workflowId`, поэтому переключение типа процесса не путает маршруты.
 */
export function useLayoutAutosave(workflowId: string, enabled: boolean): void {
  const queryClient = useQueryClient();
  const layout = useRouteDocStore((s) => s.document.layout);
  const saved = useRouteDocStore((s) => s.baseline.layout);

  /** Несохранённое из стора прямо сейчас (null — всё сохранено).
   *  Сравниваем `persistedLayout(document, baseline)` с `persistedLayout(baseline, baseline)`,
   *  чтобы элементы более новой серверной версии в `baseline.layout` не вызывали цикл. */
  const unsaved = useCallback((): WorkflowLayout | null => {
    const store = useRouteDocStore.getState();
    if (store.workflowId !== workflowId) return null;
    const next = persistedLayout(store.document, store.baseline);
    const savedLocal = persistedLayout(store.baseline, store.baseline);
    return layoutFingerprint(next) === layoutFingerprint(savedLocal) ? null : next;
  }, [workflowId]);

  const flush = useCallback(
    async (fallback?: WorkflowLayout | null) => {
      const entry = queueOf(workflowId);
      if (fallback) entry.fallback = fallback;
      if (entry.inFlight) {
        entry.queued = true;
        await entry.inFlight;
        return;
      }
      const run = async () => {
        let next = unsaved() ?? entry.fallback;
        let passes = 0;
        while (next && passes < MAX_FLUSH_PASSES) {
          passes += 1;
          entry.queued = false;
          entry.fallback = null;
          const sentFp = layoutFingerprint(next);
          let failed = false;
          try {
            const result = await saveWorkflowLayout(workflowId, next);
            entry.lastSentFp = sentFp;
            const store = useRouteDocStore.getState();
            if (store.workflowId === workflowId) store.markLayoutSaved(result.layout);
            queryClient.setQueryData<WorkflowDetail>(workflowKeys.detail(workflowId), (old) =>
              old ? { ...old, document: { ...old.document, layout: result.layout } } : old,
            );
          } catch {
            failed = true;
            entry.lastSentFp = null;
            // Сохраняем несохранённую раскладку для повторной попытки при уходе или новом триггере.
            entry.fallback = next;
            toast.error(ui.automation.layoutSaveFailed);
          }
          if (failed && !entry.queued) break;
          next = unsaved() ?? entry.fallback;
          // Если сервер вернул раскладку другой версии (удалённый элемент) и локально
          // раскладка не менялась — выходим, чтобы не зацикливать PUT и PublishDialog.
          if (next && !entry.queued && layoutFingerprint(next) === sentFp) break;
        }
      };
      const promise = run().finally(() => {
        if (entry.inFlight === promise) entry.inFlight = null;
        if (!flushers.has(workflowId) && !entry.queued) entry.lastSentFp = null;
        cleanupQueue(workflowId, entry);
      });
      entry.inFlight = promise;
      await promise;
    },
    [workflowId, queryClient, unsaved],
  );

  useEffect(() => {
    const entry = queueOf(workflowId);
    if (!enabled) {
      entry.fallback = null;
      entry.lastSentFp = null;
      cleanupQueue(workflowId, entry);
      return;
    }
    const next = unsaved();
    entry.fallback = next;
    if (!next) {
      entry.lastSentFp = null;
      cleanupQueue(workflowId, entry);
      return;
    }
    // Уже отправленную раскладку при расхождении с сервером повторно таймером не шлём.
    if (entry.lastSentFp === layoutFingerprint(next)) return;
    entry.lastSentFp = null;
    const timer = window.setTimeout(() => void flush(), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [workflowId, layout, saved, enabled, unsaved, flush]);

  useEffect(() => {
    if (!enabled) return;
    const flushNow = () => flush();
    flushers.set(workflowId, flushNow);
    return () => {
      if (flushers.get(workflowId) === flushNow) flushers.delete(workflowId);
    };
  }, [enabled, workflowId, flush]);

  // Смена маршрута или уход со страницы — отправляем несохранённое именно своего маршрута.
  useEffect(() => {
    if (!enabled) return;
    return () => {
      const entry = queues.get(workflowId);
      const next = unsaved() ?? entry?.fallback ?? null;
      if (next && entry?.lastSentFp !== layoutFingerprint(next)) {
        void flush(next);
      } else if (entry) {
        entry.fallback = null;
        entry.lastSentFp = null;
        cleanupQueue(workflowId, entry);
      }
    };
  }, [enabled, workflowId, unsaved, flush]);
}
