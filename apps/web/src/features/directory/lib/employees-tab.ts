/**
 * Вкладки модуля сотрудников внутри раздела «Компания» (#768, #1239):
 * «Сотрудники» (дефолт, без параметра `view`) и «Структура» (`?view=structure`).
 * Неизвестный `view` (в т.ч. `absences` при выключенном флаге) сбрасывается
 * на дефолтную вкладку, сохраняя остальные параметры URL (`cards`).
 */
export type EmployeesTab = 'list' | 'structure';

/** Определяет активную вкладку сотрудников по query-параметру `view`. */
export function resolveEmployeesTab(view: string | undefined): EmployeesTab {
  return view === 'structure' ? 'structure' : 'list';
}

/** Канонический адрес вкладки: у списка сотрудников параметра `view` нет. */
export function employeesTabSearch(tab: EmployeesTab): Record<string, string> {
  return tab === 'structure' ? { view: 'structure' } : {};
}

/**
 * Нужна ли нормализация URL: возвращает `null`, если адрес канонический
 * (`view` отсутствует или равен `'structure'`), иначе `undefined` (снять параметр).
 */
export function canonicalEmployeesView(view: string | undefined): null | undefined {
  if (view === undefined || view === 'structure') return null;
  return undefined;
}
