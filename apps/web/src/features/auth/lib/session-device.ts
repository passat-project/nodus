import { ui } from '@nodus/contracts';

/** Распознанное описание устройства и браузера из заголовка `User-Agent` (#2060). */
export interface ParsedSessionDevice {
  /** Читаемая подпись вида `Chrome · Windows` или `Nodus Desktop · Windows`. */
  title: string;
  /** Категория для выбора иконки устройства в списке сессий. */
  kind: 'desktop' | 'mobile' | 'unknown';
}

/** Определяет клиент/браузер по строке `User-Agent`. */
function detectBrowser(ua: string): string | null {
  if (/NodusDesktop|Nodus\//i.test(ua)) return 'Nodus Desktop';
  if (/YaBrowser\//i.test(ua)) return 'Яндекс Браузер';
  if (/Edg(?:A|iOS)?\//i.test(ua)) return 'Edge';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//i.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return null;
}

/** Определяет операционную систему и форм-фактор по строке `User-Agent`. */
function detectOs(ua: string): { label: string | null; mobile: boolean } {
  if (/iPhone/i.test(ua)) return { label: 'iPhone', mobile: true };
  if (/iPad/i.test(ua)) return { label: 'iPad', mobile: true };
  if (/Android/i.test(ua)) return { label: 'Android', mobile: true };
  if (/Windows/i.test(ua)) return { label: 'Windows', mobile: false };
  if (/Macintosh|Mac OS X/i.test(ua)) return { label: 'macOS', mobile: false };
  if (/Linux/i.test(ua)) return { label: 'Linux', mobile: false };
  return { label: null, mobile: false };
}

/**
 * Преобразует сырой `User-Agent` сессии в компактное человекочитаемое имя
 * устройства для вкладки «Активные сессии» (#2060).
 */
export function parseSessionDevice(userAgent: string | null): ParsedSessionDevice {
  const raw = userAgent?.trim() ?? '';
  if (!raw) {
    return { title: ui.auth.securitySessionUnknownDevice, kind: 'unknown' };
  }
  const browser = detectBrowser(raw);
  const os = detectOs(raw);
  if (browser && os.label) {
    return { title: `${browser} · ${os.label}`, kind: os.mobile ? 'mobile' : 'desktop' };
  }
  if (browser) {
    return { title: browser, kind: os.mobile ? 'mobile' : 'desktop' };
  }
  if (os.label) {
    return { title: os.label, kind: os.mobile ? 'mobile' : 'desktop' };
  }
  return { title: ui.auth.securitySessionUnknownDevice, kind: 'unknown' };
}

const SESSION_DATE_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** Форматирует время начала сессии (`createdAt`) для строки метаданных (#2060). */
export function formatSessionStartedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return SESSION_DATE_FORMATTER.format(date);
}
