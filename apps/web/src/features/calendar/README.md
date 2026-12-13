# `features/calendar` — раздел «Календарь → Ресурсы» и «Автоматизация → Ресурсы»

Клиентская часть модуля `calendar` (#470, эпик #475, ADR-0067): экран планирования и бронирования ресурсов компании на диаграмме Ганта («Календарь → Ресурсы»), карточка-слайдер бронирования (`CardKind = 'booking'`) и вкладка настройки типов ресурсов («Автоматизация → Ресурсы»).

## Основные экраны и компоненты

- **`pages/calendar-page.tsx`:** точка входа `/calendar` — вкладка **Ресурсы** (Гант или компактный **Список** по умолчанию на мобильном PWA) и вкладка **Права доступа** (`?tab=access`, `ModuleAccessMatrix`). Состояние фильтров, масштаба (`day | week | month | year | list`), даты и пресетов (`my_bookings`, `my_trips`) хранится в URL (`lib/calendar-view-state.ts`).
- **`components/gantt/`:** тулбар (`resources-toolbar.tsx`) с чипами типов и пресетами **Мои брони** / **Мои поездки**, диаграмма Ганта (`resources-gantt.tsx`, `resources-gantt-row.tsx`, `resource-booking-bar.tsx`) поверх общего таймлайна `shared/ui/timeline`, а также табличный режим (`resources-list-view.tsx`). Поддерживается протяжка пустой дорожки для быстрого создания и мгновенный drag/resize полос с оптимистичным обновлением и откатом при конфликте.
- **`components/dialogs/`:**
  - `booking-form-dialog.tsx` (+ `booking-form-fields.tsx`, `use-booking-form.ts`, `booking-conflict-banner.tsx`) — форма создания/редактирования бронирования: конкретный ресурс или **Любой свободный**, парный связанный ресурс (**Автомобиль + Водитель** и опция **Поеду сам**), бессрочная выдача **До возврата**, повторения, динамические портальные атрибуты типа, скрытие деталей (`hideDetails`), проверка доступности в реальном времени и пропуск занятых дат серии.
  - `resource-passport-dialog.tsx` (+ `resource-passport-fields.tsx`) — паспорт ресурса (название, характеристики, цвет, пул количества 1–50, ответственный, статус **Доступен / На обслуживании**, архивация с отменой активных броней).
- **`components/card/`:** карточка-слайдер бронирования (`booking-card.tsx`, `booking-card-details.tsx`) — отображение статуса и деталей с учётом `detailsHidden`, действия **Подтвердить / Отклонить** (для заявок `pending`), **Вернуть ресурс** (для бессрочных или активных выдач), редактирование, отмена одиночной брони или охвата серии (`this | following | all`), гашение уведомлений по `resource_booking`.
- **`components/admin/`:** вкладка **Автоматизация → Ресурсы** (`resource-types-tab.tsx` и панели правил, конструктора формы на Атрибутах и матрицы доступа `book` / `manageResources`).

## Слои и моки

- Запросы и TanStack Query-хуки живут в `shared/calendar/calendar-api.ts`; пересчёт локальной шкалы Минска — в `lib/booking-timeline.ts`, цвета и иконки — в `lib/resource-visual.ts`.
- MSW-моки для dev-режима (`api/mocks/resources-handlers.ts`, `resources-mock-store.ts`, `resources-mock-bookings.ts`, `resources-mock-booking-actions.ts`, `resources-mock-catalog.ts`, `resources-mock-seed.ts`) поддерживают паритет с контрактами, проверяемый тестом `resources-mocks.parity.test.ts`.
