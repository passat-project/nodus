// Правила гигиены каталога `docs/gotchas/`: бюджет размера файлов (≤ 25 КБ),
// длина одного пункта, синхронность индекса README, валидность внутренних ссылок
// и запрет дневников отладки. Чистая логика без I/O — проверяется CLI и тестами.

/**
 * Пороговые лимиты каталога ловушек (`docs/gotchas/`).
 * Потолок файла гарантирует чтение целиком одним `Read` в любом агентном харнессе.
 */
export const GOTCHAS_LIMITS = {
  /** Мягкий порог предупреждения по размеру одного файла (25 КБ). */
  warnFileBytes: 25 * 1024,
  /** Жёсткий потолок размера одного файла (26 КБ) — выше нужно резать по подтеме. */
  maxFileBytes: 26 * 1024,
  /** Мягкий порог предупреждения по длине одного пункта-буллита (символы). */
  warnBulletChars: 650,
  /** Жёсткий потолок длины одного пункта-буллита (символы) — защита от простыней. */
  maxBulletChars: 800,
  /** Минимум записей для отдельной области (ниже — предупреждение про однострочку). */
  minAreaBullets: 3,
};

/** Регулярное выражение ссылок таблицы областей в `docs/gotchas/README.md`. */
const INDEX_ROW_RE = /^\|\s*\[([^\]]+)\]\(([^)]+\.md)\)\s*\|/gm;

/** Регулярное выражение относительных Markdown-ссылок на соседние `.md`-файлы. */
const RELATIVE_MD_LINK_RE = /\]\(([^)#/:]+\.md)(?:#[^)]+)?\)/g;

/** Запрещённые маркеры истории отладки и устаревших путей прода. */
const FORBIDDEN_PATTERNS = [
  { label: 'дневник раундов', re: /\bраунд(?:а|е|ы|ов)?\s+\d+\b/i },
  { label: 'устаревший путь прода Windows', re: /NodusProd|nodus-rel/i },
];

/**
 * Извлекает список имён файлов областей из таблицы `docs/gotchas/README.md`.
 * @param {string} readmeText Содержимое `docs/gotchas/README.md`.
 * @returns {string[]} Массив имён `.md`-файлов из таблицы индекса.
 */
export function parseReadmeIndex(readmeText) {
  const indexed = [];
  for (const match of readmeText.matchAll(INDEX_ROW_RE)) {
    indexed.push(match[2].trim());
  }
  return indexed;
}

/**
 * Считает буллиты верхнего уровня (`- ...`) в файле области и возвращает их длины.
 * @param {string} text Текст файла области.
 * @returns {Array<{ line: number, chars: number, text: string }>} Список буллитов.
 */
export function extractBullets(text) {
  const bullets = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('- ')) {
      bullets.push({ line: i + 1, chars: line.length, text: line });
    }
  }
  return bullets;
}

/**
 * Формирует строку результата проверки в формате, совместимом с `incubator:check`.
 * @param {string} name Название проверки.
 * @param {'OK'|'WARN'|'FAIL'} status Итоговый статус.
 * @param {string[]} details Детали нарушений или предупреждений.
 */
const entry = (name, status, details = []) => ({ name, status, details });

/**
 * Выполняет полную проверку каталога `docs/gotchas/` без обращения к диску.
 * @param {{ readmeText: string, files: Array<{ filename: string, text: string }> }} input
 *   Содержимое `README.md` и всех файлов областей (без `README.md`).
 * @returns {{ results: Array<{ name: string, status: string, details: string[] }>, stats: object }}
 */
export function validateGotchas({ readmeText, files }) {
  const results = [];
  const fileNames = new Set(files.map((file) => file.filename));
  const indexed = parseReadmeIndex(readmeText);
  const indexedSet = new Set(indexed);

  // 1. Синхронность индекса README.md и фактических файлов на диске.
  const missingInIndex = [...fileNames].filter((name) => !indexedSet.has(name)).sort();
  const missingOnDisk = [...indexedSet].filter((name) => !fileNames.has(name)).sort();
  const duplicateInIndex = indexed.filter((name, idx) => indexed.indexOf(name) !== idx);
  const indexDetails = [
    ...missingInIndex.map((name) => `Файл отсутствует в таблице README.md: ${name}`),
    ...missingOnDisk.map(
      (name) => `Ссылка в таблице README.md ведёт на несуществующий файл: ${name}`,
    ),
    ...duplicateInIndex.map((name) => `Дубль файла в таблице README.md: ${name}`),
  ];
  results.push(
    entry('Индекс README.md ↔ файлы областей', indexDetails.length ? 'FAIL' : 'OK', indexDetails),
  );

  // 2. Бюджет размера файлов (чтобы каждый файл читался целиком за один Read).
  const sizeFails = [];
  const sizeWarns = [];
  let totalBytes = Buffer.byteLength(readmeText, 'utf8');
  for (const file of files) {
    const bytes = Buffer.byteLength(file.text, 'utf8');
    totalBytes += bytes;
    const kb = (bytes / 1024).toFixed(1);
    if (bytes > GOTCHAS_LIMITS.maxFileBytes) {
      sizeFails.push(
        `${file.filename}: ${kb} КБ > потолка ${(GOTCHAS_LIMITS.maxFileBytes / 1024).toFixed(0)} КБ — разрежь по подтеме`,
      );
    } else if (bytes > GOTCHAS_LIMITS.warnFileBytes) {
      sizeWarns.push(
        `${file.filename}: ${kb} КБ приближается к потолку — готовь разрез по подтеме`,
      );
    }
  }
  results.push(
    entry(
      'Размер файлов (≤ 25 КБ / жёстко 26 КБ)',
      sizeFails.length ? 'FAIL' : sizeWarns.length ? 'WARN' : 'OK',
      [...sizeFails, ...sizeWarns],
    ),
  );

  // 3. Длина отдельных пунктов-буллитов и минимальная наполненность области.
  const bulletFails = [];
  const bulletWarns = [];
  const thinAreas = [];
  let totalBullets = 0;
  for (const file of files) {
    const bullets = extractBullets(file.text);
    totalBullets += bullets.length;
    if (bullets.length < GOTCHAS_LIMITS.minAreaBullets) {
      thinAreas.push(
        `${file.filename}: только ${bullets.length} записей (область создаётся от ${GOTCHAS_LIMITS.minAreaBullets}+)`,
      );
    }
    for (const bullet of bullets) {
      if (bullet.chars > GOTCHAS_LIMITS.maxBulletChars) {
        bulletFails.push(
          `${file.filename}:${bullet.line} — ${bullet.chars} знаков > потолка ${GOTCHAS_LIMITS.maxBulletChars}`,
        );
      } else if (bullet.chars > GOTCHAS_LIMITS.warnBulletChars) {
        bulletWarns.push(
          `${file.filename}:${bullet.line} — ${bullet.chars} знаков (ориентир ≤ 450, проверь сжатие)`,
        );
      }
    }
  }
  results.push(
    entry(
      'Плотность записей (≤ 800 знаков на пункт)',
      bulletFails.length ? 'FAIL' : bulletWarns.length ? 'WARN' : 'OK',
      [...bulletFails, ...bulletWarns],
    ),
  );
  if (thinAreas.length) {
    results.push(entry('Наполненность областей (≥ 3 записей)', 'WARN', thinAreas));
  }

  // 4. Внутренние относительные ссылки, LF-окончания и запрет исторического мусора.
  const allDocs = [{ filename: 'README.md', text: readmeText }, ...files];
  const validTargets = new Set(['README.md', ...fileNames]);
  const brokenLinks = [];
  const crlfFiles = [];
  const forbiddenHits = [];
  for (const doc of allDocs) {
    if (doc.text.includes('\r'))
      crlfFiles.push(`${doc.filename}: найдены CRLF-переводы строк (должен быть LF)`);
    for (const match of doc.text.matchAll(RELATIVE_MD_LINK_RE)) {
      const target = match[1];
      if (!validTargets.has(target))
        brokenLinks.push(`${doc.filename} → ${target} (файл не найден)`);
    }
    if (doc.filename === 'README.md') continue;
    const lines = doc.text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.re.test(lines[i])) {
          forbiddenHits.push(`${doc.filename}:${i + 1} — ${rule.label}`);
        }
      }
    }
  }
  results.push(
    entry(
      'Относительные ссылки внутри docs/gotchas/',
      brokenLinks.length ? 'FAIL' : 'OK',
      brokenLinks,
    ),
  );
  results.push(entry('Окончания строк LF', crlfFiles.length ? 'FAIL' : 'OK', crlfFiles));
  results.push(
    entry(
      'Нет дневников раундов и устаревшего прода',
      forbiddenHits.length ? 'FAIL' : 'OK',
      forbiddenHits,
    ),
  );

  return {
    results,
    stats: {
      areaCount: files.length,
      totalBullets,
      totalKb: Number((totalBytes / 1024).toFixed(1)),
    },
  };
}
