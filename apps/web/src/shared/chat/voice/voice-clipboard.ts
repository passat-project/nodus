/**
 * Безопасное копирование строки в буфер обмена (#1241): штатный
 * `navigator.clipboard`, а на не-HTTPS dev-контурах — резервный `execCommand`.
 * Возвращает true, если текст скопирован.
 */
export async function copyTextToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Переходим на резервный способ ниже.
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
