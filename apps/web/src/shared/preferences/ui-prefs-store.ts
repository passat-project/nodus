import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { CalendarViewPref, CardKind, CardTabsPref, UiPreferences } from '@nodus/contracts';

import { uiPrefsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';
import { useAuthStore } from '../auth-store.js';

/**
 * Персонализация (концепт «Персональный порядок», #4; раскладка карточек —
 * #744/#745): ЛИЧНЫЙ скоуп одним DTO contracts (`uiPreferencesSchema`) —
 * формат зеркалит API `GET/PUT /api/v1/me/preferences`. Пустой скоуп =
 * слой не задан (личный ?? системный). Верхние вкладки кастомизации не
 * подлежат (вердикт #4).
 *
 * ОБЩИЙ скоуп (`company`) локально не пишется и не применяется (AUD-032):
 * серверного хранения общих настроек нет, и «Применить порядок для всех»
 * менял только браузер админа. Поле сохранено в форме ради совместимости
 * персиста; действует только личный слой.
 *
 * localStorage — мгновенный кэш, ключ НА ПОЛЬЗОВАТЕЛЯ
 * (`nodus-ui-prefs-v1:<userId>`): на общем компьютере настройки одного
 * сотрудника не применяются другому. После логина стор перечитывается из
 * ключа пользователя (и затем гидратируется серверным GET — ui-prefs-sync).
 */
interface UiPrefsState {
  personal: UiPreferences;
  /** Общий скоуп — только чтение legacy-персиста, НЕ применяется (AUD-032). */
  company: UiPreferences;
  /** Счётчик ЛОКАЛЬНЫХ действий (не гидратация): по нему sync отличает
   *  правку пользователя от загрузки кэша при смене аккаунта. */
  localRevision: number;
  /** Порядок и скрытые модули рейки — всегда ЛИЧНЫЕ. */
  applyNav: (order: string[], hidden: string[]) => void;
  /** Личная раскладка карточки вида (#746): оптимистично, сразу. */
  setCardTabs: (kind: CardKind, pref: CardTabsPref) => void;
  /** Плашка таймера (#1049): размер/секунды из плашки оболочки (частичный
   *  патч — непереданные поля сохраняются). */
  setTimerWidget: (patch: { expanded?: boolean; showSeconds?: boolean }) => void;
  /** Последний выбранный режим календаря встреч (#1520). */
  setCalendarView: (calendarView: CalendarViewPref) => void;
  /** Полная замена личного слоя (гидратация с сервера). */
  replacePersonal: (preferences: UiPreferences) => void;
  /** Точечный сброс порядка и скрытых модулей левой рейки без потери остальных личных настроек (#1917). */
  resetNav: () => void;
  /** Полный сброс ЛИЧНОГО слоя (для тестов и полной очистки). */
  resetPersonal: () => void;
}

const USERLESS_KEY = 'anonymous';
const STORE_NAME = 'nodus-ui-prefs-v1';

function scopedKey(userId: string | null): string {
  return `${STORE_NAME}:${userId ?? USERLESS_KEY}`;
}

const userScopedStorage = createJSONStorage<UiPrefsState>(() => ({
  getItem: () => localStorage.getItem(scopedKey(useAuthStore.getState().user?.id ?? null)),
  setItem: (_name: string, value: string) =>
    localStorage.setItem(scopedKey(useAuthStore.getState().user?.id ?? null), value),
  removeItem: () => localStorage.removeItem(scopedKey(useAuthStore.getState().user?.id ?? null)),
}));

/**
 * Прочитать кэш настроек ИМЕННО этого пользователя (не через rehydrate:
 * очистка стора перед rehydrate записывала пустой envelope в ключ нового
 * пользователя и стирала его кэш — гонка смены пользователя).
 */
function readScopedPreferences(userId: string | null): Pick<UiPrefsState, 'personal' | 'company'> {
  try {
    const raw = localStorage.getItem(scopedKey(userId));
    if (!raw) return { personal: {}, company: {} };
    const parsed = JSON.parse(raw) as { state?: unknown };
    const envelope = uiPrefsEnvelopeSchema.safeParse(parsed.state);
    return envelope.success ? envelope.data : { personal: {}, company: {} };
  } catch {
    return { personal: {}, company: {} };
  }
}

export const useUiPrefsStore = create<UiPrefsState>()(
  persist(
    (set) => ({
      personal: {},
      company: {},
      localRevision: 0,
      applyNav: (order, hidden) =>
        set((s) => ({
          personal: { ...s.personal, navOrder: order, navHidden: hidden },
          localRevision: s.localRevision + 1,
        })),
      setCardTabs: (kind, pref) =>
        set((s) => ({
          personal: {
            ...s.personal,
            cardTabs: { ...s.personal.cardTabs, [kind]: pref },
          },
          localRevision: s.localRevision + 1,
        })),
      setTimerWidget: (patch) =>
        set((s) => {
          // undefined-поля патча не затирают сохранённые значения (#1049).
          const current = s.personal.timerWidget ?? {};
          const next = {
            expanded: patch.expanded ?? current.expanded,
            showSeconds: patch.showSeconds ?? current.showSeconds,
          };
          return {
            personal: { ...s.personal, timerWidget: next },
            localRevision: s.localRevision + 1,
          };
        }),
      setCalendarView: (calendarView) =>
        set((s) => ({
          personal: { ...s.personal, calendarView },
          localRevision: s.localRevision + 1,
        })),
      replacePersonal: (preferences) => set({ personal: preferences }),
      resetNav: () =>
        set((s) => {
          const next = { ...s.personal };
          delete next.navOrder;
          delete next.navHidden;
          return { personal: next, localRevision: s.localRevision + 1 };
        }),
      resetPersonal: () => set((s) => ({ personal: {}, localRevision: s.localRevision + 1 })),
    }),
    {
      name: STORE_NAME,
      version: 1,
      storage: userScopedStorage,
      merge: zodPersistMerge<UiPrefsState>(uiPrefsEnvelopeSchema),
    },
  ),
);

/**
 * Смена пользователя (вход/выход/переключение): in-memory личный слой
 * очищается и перечитывается из ключа ЭТОГО пользователя. Кэш прежнего
 * пользователя в localStorage не удаляется — следующий вход быстрый.
 * Серверная гидратация — отдельно (`startPreferencesSync`).
 */
let currentUserId: string | null = useAuthStore.getState().user?.id ?? null;

useAuthStore.subscribe((state) => {
  const nextUserId = state.user?.id ?? null;
  if (nextUserId === currentUserId) return;
  currentUserId = nextUserId;
  // Читаем кэш НОВОГО пользователя и сразу ставим его; persist запишет это
  // значение в его же ключ (пустой — только если кэша действительно нет).
  useUiPrefsStore.setState(readScopedPreferences(nextUserId));
});
