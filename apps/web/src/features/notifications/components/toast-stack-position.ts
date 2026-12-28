/**
 * Верхний отступ колонки веб-тостов (#1811): под h-14 топбара и h-14 шапкой
 * раздела (10rem + зазор 14px); в «Отчётах» два ряда шапки (дерево + заголовок
 * и фильтры), поэтому колонка опускается до 15rem + 14px и не перекрывает
 * кнопки «Настроить»/«Меню отчёта»/фильтры.
 */
export function toastColumnTopClass(pathname: string): string {
  return pathname.startsWith('/reports') ? 'top-[calc(15rem+14px)]' : 'top-[calc(10rem+14px)]';
}
