import { ui } from '@nodus/contracts';

/**
 * Вкладка «Отсутствия» раздела «Сотрудники» (#1097): график отсутствий —
 * сотрудники слева, даты сверху, полосы с причиной. Каркас страницы;
 * таймлайн, окно отсутствия и режим «График отпусков» — в компонентах фичи.
 */
export function AbsencesPage() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 px-6">
        <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
          {ui.absences.title}
        </h1>
      </header>
    </div>
  );
}
