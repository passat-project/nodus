/**
 * Верхний отступ колонки веб-тостов (#1811): под h-14 топбара и h-14 шапкой
 * раздела (10rem + зазор 14px); в «Отчётах» два ряда шапки (дерево + заголовок
 * и фильтры), поэтому колонка опускается до 15rem + 14px и не перекрывает
 * кнопки «Настроить»/«Меню отчёта»/фильтры. В мобильном «Календаре» тулбар
 * двухрядный (навигация периода + приглашения + вид) и заканчивается около
 * 270px — колонка уходит ниже него (17.5rem + 14px).
 */
export function toastColumnTopClass(pathname: string, isMobile = false): string {
  if (pathname.startsWith('/reports')) return 'top-[calc(15rem+14px)]';
  if (isMobile && pathname.startsWith('/calendar')) return 'top-[calc(17.5rem+14px)]';
  return 'top-[calc(10rem+14px)]';
}
