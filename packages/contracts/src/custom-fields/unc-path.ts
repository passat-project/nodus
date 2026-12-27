/**
 * Грамматика UNC-пути значения «Ссылка или путь» (#558, ADR-0029 Р11) —
 * ОДНА для сохранения значения (API/веб), настроек файловых серверов и
 * моков. Исполнение пути проверяет оболочка отдельно (Rust), но store-
 * граница не должна принимать `..`, NUL и имена устройств.
 */
const MAX_PATH_LENGTH = 2000;

/** Запрещённые в имени сегмента пути символы Windows (включая прямой слэш). */
const INVALID_SEGMENT = /[<>:"|?*\\/]/;
/** Управляющие символы (Cc) и Unicode BiDi-управляющие (форматирование направления текста). */
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
/** Имена устройств DOS: `CON`, `NUL`, `COM1`… даже с расширением (`CON.txt`). */
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/** Имя сервера: DNS-метка/IP-фрагмент, без пробелов и обратных слэшей. */
const SERVER_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?$/i;
/** Имя общей папки: пробелы допустимы, служебные символы — нет. */
const SHARE_NAME = /^[^\\/:*?"<>|\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+$/u;
/** Локальные / loopback адреса, запрещённые для сетевых UNC-путей. */
const FORBIDDEN_LOOPBACK_IPV4 =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
/** Встроенные административные шары Windows (`C$`..`Z$`, `ADMIN$`, `IPC$`, `PRINT$`, `FAX$`). */
const ADMIN_SHARE_NAME = /^(?:[a-z]\$|admin\$|ipc\$|print\$|fax\$)$/i;

/** Проверяет, не указывает ли имя сервера на локальный узел (loopback / unspecified),
 *  включая `*.ipv6-literal.net` и нестандартные числовые/сокращённые формы IPv4. */
function isForbiddenLocalServer(value: string): boolean {
  const lower = value.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === 'ipv6-literal.net' ||
    lower.endsWith('.ipv6-literal.net') ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '::'
  ) {
    return true;
  }
  if (FORBIDDEN_LOOPBACK_IPV4.test(lower)) return true;
  // Нормализация WHATWG URL раскрывает сокращённые/целочисленные/восьмеричные/hex IPv4
  // (`127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1`, `0`) в канонический dotted-quad.
  try {
    const parsedHost = new URL(`http://${lower}`).hostname;
    if (
      parsedHost === 'localhost' ||
      parsedHost.endsWith('.localhost') ||
      parsedHost === '0.0.0.0' ||
      parsedHost === '[::1]' ||
      parsedHost === '[::]' ||
      FORBIDDEN_LOOPBACK_IPV4.test(parsedHost)
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function validServer(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 253 &&
    SERVER_NAME.test(value) &&
    !isForbiddenLocalServer(value)
  );
}

function validShare(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 80 &&
    value !== '.' &&
    value !== '..' &&
    !value.endsWith('.') &&
    !value.endsWith(' ') &&
    !ADMIN_SHARE_NAME.test(value) &&
    SHARE_NAME.test(value)
  );
}

/** Валидация имени сервера — одна на путь и allowlist. */
export function validUncServer(value: string): boolean {
  return validServer(value);
}

/** Валидация имени общей папки — одна на путь и allowlist. */
export function validUncShare(value: string): boolean {
  return validShare(value);
}

/** Разобранный UNC-путь значения «Ссылка или путь». */
export interface UncPathParts {
  server: string;
  share: string;
  /** Строка для открытия: без хвостовых разделителей. */
  path: string;
}

/**
 * Строгая проверка UNC-пути: `\\server\share[\…]` без `..`, NUL,
 * управляющих символов, имён устройств и хвостовых точек/пробелов.
 * Пространство имён устройства (`\\?\`, `\\.\`) запрещено.
 */
export function parseUncPath(raw: unknown): UncPathParts | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_PATH_LENGTH) return null;
  if (raw.trim() !== raw) return null;
  if (!raw.startsWith('\\\\') || raw.startsWith('\\\\?\\') || raw.startsWith('\\\\.\\')) {
    return null;
  }
  if (CONTROL_OR_BIDI.test(raw)) return null;
  // Хвостовой разделитель — законная запись папки; открываем без него.
  const path = raw.replace(/\\+$/, '');
  if (!path.startsWith('\\\\') || path.length <= 2) return null;
  const segments = path.slice(2).split('\\');
  if (segments.length < 2) return null;
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') return null;
    if (INVALID_SEGMENT.test(segment)) return null;
    if (segment.endsWith('.') || segment.endsWith(' ')) return null;
    const base = (segment.split('.')[0] ?? '').trimEnd();
    if (DEVICE_NAME.test(base)) return null;
  }
  const [server, share] = segments as [string, string];
  if (!validServer(server) || !validShare(share)) return null;
  return { server, share, path };
}

/**
 * Расширения, которые нельзя ЗАПУСКАТЬ из значения-пути: исполняемые файлы,
 * скрипты, установщики и ярлыки. Для них доступно только «Показать в папке».
 * Список — политика оболочки; Rust-сторона проверяет его независимо.
 */
export const REVEAL_ONLY_EXTENSIONS = [
  'exe',
  'com',
  'bat',
  'cmd',
  'pif',
  'scr',
  'sct',
  'shs',
  'msi',
  'msp',
  'ps1',
  'psm1',
  'ps1xml',
  'psc1',
  'pssc',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'hta',
  'cpl',
  'lnk',
  'url',
  'reg',
  'inf',
  'scf',
  'msc',
  'jar',
  'py',
  'pyw',
  'application',
  'appref-ms',
  'appx',
  'appxbundle',
  'msix',
  'msixbundle',
  'gadget',
  'dll',
  'ocx',
  'sys',
  'drv',
  'xll',
  'vsto',
  'chm',
  'msh',
  'mshxml',
  'xbap',
  'dotm',
  'docm',
  'xlsm',
  'xltm',
  'pptm',
  'potm',
  'ppsm',
  'sldm',
  'xlsb',
  'xlam',
  'xla',
  'ppam',
  'wll',
  'wbk',
  'accdb',
  'accde',
  'iso',
  'img',
  'vhd',
  'vhdx',
  'diagcab',
  'settingcontent-ms',
  'search-ms',
  'searchconnector-ms',
  'website',
  'library-ms',
  'appinstaller',
  'msu',
  'mst',
  'rdp',
  'iqy',
  'slk',
  'theme',
  'themepack',
  'deskthemepack',
  'pyc',
  'pyo',
  'pyz',
  'pyzw',
  'ws',
  'wsc',
  'ps2',
  'psd1',
  'jnlp',
  'cer',
  'crt',
  'der',
  'pfx',
  'ade',
  'adp',
  'mdb',
  'mde',
  'vba',
  'vsmacros',
] as const;

/**
 * Строгий белый список расширений, разрешённых к прямому системному открытию
 * из UNC-ссылок и менеджера загрузок (W15-07): документы без макросов,
 * растровые изображения (без SVG), медиа и инженерные/CAD-форматы проектной
 * компании. Все остальные форматы (включая файлы без расширения) открываются
 * только через «Показать в папке». Rust-сторона зеркалирует этот же список.
 */
export const SAFE_OPEN_EXTENSIONS = [
  // Документы без макросов и табличные/текстовые файлы
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'odt',
  'ods',
  'odp',
  'txt',
  'csv',
  'md',
  // Растровые изображения (без активного SVG)
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'heic',
  'heif',
  'avif',
  'ico',
  // Аудио и видео
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'flac',
  'aac',
  'mp4',
  'mov',
  'webm',
  'avi',
  'mkv',
  // Инженерные, чертёжные и BIM/CAD форматы проектной организации
  'dwg',
  'dxf',
  'rvt',
  'rfa',
  'rte',
  'ifc',
  'nwd',
  'nwc',
  'nwf',
  'pln',
  'pla',
  'cdw',
  'spw',
  'frw',
  'a3d',
  'm3d',
  'stp',
  'step',
  'igs',
  'iges',
  '3ds',
  'obj',
  'skp',
  'stl',
  'fbx',
  'las',
  'laz',
  'e57',
] as const;

const REVEAL_ONLY_EXTENSION_SET: ReadonlySet<string> = new Set(REVEAL_ONLY_EXTENSIONS);
const SAFE_OPEN_EXTENSION_SET: ReadonlySet<string> = new Set(SAFE_OPEN_EXTENSIONS);

/** Проверяет, содержит ли сегмент UNC-пути Windows Shell Namespace Junction / CLSID-суффикс (`.{GUID}`). */
function hasClsidSuffix(segment: string): boolean {
  const dot = segment.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = segment.slice(dot + 1);
  return ext.includes('{') || ext.includes('}');
}

/**
 * Файл такого типа разрешено только показать в папке (не запускать).
 * Политика allowlist-first (W15-02, W15-07, #1917):
 * - прямое открытие разрешено для расширений из `SAFE_OPEN_EXTENSIONS`;
 * - корень шары (`\\server\share`), сетевые подпапки без точки-расширения
 *   (`\\server\share\2026\Объект А`) и явно помеченные хвостовым `\` директории
 *   (не маскирующиеся под исполняемое расширение и не содержащие Windows CLSID-суффикс `.{GUID}`)
 *   открываются кнопкой «Открыть» (если на ФС по такому пути окажется не-директория, Rust-сторона
 *   проверяет `should_block_direct_open(&path, meta.is_dir())` и переводит в `reveal_only`);
 * - файлы с опасным/неизвестным расширением (в т.ч. `.exe`, `.bat`, `.v1.2`) и пути с CLSID — только «Показать в папке».
 */
export function isRevealOnlyUncPath(raw: unknown): boolean {
  const path = parseUncPath(raw);
  if (!path) return true;
  const segments = path.path.slice(2).split('\\');
  // Корень шары `\\server\share` — это всегда папка, её открытие безопасно в Проводнике.
  if (segments.length <= 2) return false;
  // Защита от Windows Shell Namespace Junction / Folder Shortcut CLSID (`.{GUID}`) в любом сегменте пути.
  if (segments.slice(2).some((segment) => hasClsidSuffix(segment))) {
    return true;
  }
  const name = segments[segments.length - 1] ?? '';
  if (!name || name.endsWith('.') || name.endsWith(' ') || CONTROL_OR_BIDI.test(name)) {
    return true;
  }
  const dot = name.lastIndexOf('.');
  // Сетевая подпапка без точки-расширения — разрешаем «Открыть» в Проводнике (#1917).
  if (dot === -1) return false;
  // Ведущая точка (`.exe`, `.env`) или хвостовая точка — только «Показать в папке».
  if (dot === 0 || dot === name.length - 1) return true;
  const extension = name.slice(dot + 1).toLowerCase();
  // Явно помеченная директория с хвостовым `\` (например `\\server\share\archive.v1.2\`)
  // открывается в Проводнике, если расширение не входит в список опасных исполняемых.
  const explicitDir = typeof raw === 'string' && raw.endsWith('\\');
  if (explicitDir && !REVEAL_ONLY_EXTENSION_SET.has(extension)) return false;
  return !SAFE_OPEN_EXTENSION_SET.has(extension);
}
