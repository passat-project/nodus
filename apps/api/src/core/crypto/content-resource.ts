/**
 * Ресурс подписи контента файла (#57, ADR-0013; #1007): версия и флаг
 * нормализации `office=1` входят в подпись. Один строитель на генерацию
 * ссылки (`SignedUrlService`) и на проверку (контроллер контента) — рассинхрон
 * флагов невозможен: добавить `office=1` к обычной ссылке, не зная подписи,
 * нельзя.
 */
export function contentResourceId(
  fileId: string,
  options: { version?: number; office?: boolean } = {},
): string {
  const version = options.version === undefined ? '' : `:v${options.version}`;
  return `${fileId}${version}${options.office ? ':office' : ''}`;
}
