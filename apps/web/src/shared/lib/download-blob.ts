/**
 * Безопасное скачивание `Blob` через временный `ObjectURL` с отложенным `revokeObjectURL`
 * (1 сек) — предотвращает обрыв загрузки в WebView2 (`apps/desktop`, #1466).
 */
export function downloadBlobFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
