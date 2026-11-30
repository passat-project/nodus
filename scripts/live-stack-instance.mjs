/**
 * Идентичность изолированной песочницы worktree (#1115): worktree сам по себе
 * не выделяет внешние ресурсы (порты/БД/Redis), поэтому live-stack получает
 * стабильный instance из имени каталога. Основное дерево `nodus` сохраняет
 * канонические `:3011/:3012/:4173` + `nodus_night`; дополнительные —
 * детерминированный слот 1..8 от slug, отдельную БД и Redis logical db.
 * Редкая коллизия хэша решается явным `--instance <другой-slug>` или
 * `--slot <1..8>` / `LIVE_STACK_SLOT` (слот важен только для портов/Redis).
 */
import path from 'node:path';

const CANONICAL = {
  slug: 'main',
  slot: 0,
  database: 'nodus_night',
  redisDb: 1,
  ports: { api: 3011, gateway: 3012, web: 4173 },
};

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function slugify(value) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug)) {
    throw new Error(
      `live-stack instance: некорректный slug «${value}» — нужны 1–30 символов a-z0-9 с дефисами`,
    );
  }
  return slug;
}

function argValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} требует значение`);
  return value;
}

function slotValue(raw) {
  if (raw === undefined) return undefined;
  const slot = Number(raw);
  if (!Number.isInteger(slot) || slot < 1 || slot > 8) {
    throw new Error(`live-stack slot: ожидается целое 1..8, получено «${raw}»`);
  }
  return slot;
}

/** Slug по умолчанию: `nodus` = main; `nodus-1049` = `1049`; иное имя —
 *  само имя каталога. Slug стабилен именно для worktree, а не ветки: ветку
 *  можно переименовать, каталог живёт весь цикл приёмки. */
export function defaultSlugForRoot(root) {
  const base = path.basename(root).toLowerCase();
  if (base === 'nodus') return 'main';
  return slugify(base.startsWith('nodus-') ? base.slice('nodus-'.length) : base);
}

export function resolveLiveStackInstance({ root, argv = process.argv, env = process.env }) {
  const explicit = argValue(argv, '--instance') ?? env.LIVE_STACK_INSTANCE;
  const slug = explicit ? slugify(explicit) : defaultSlugForRoot(root);
  if (slug === 'main' || slug === 'nodus') {
    return { ...CANONICAL, isDefault: true, explicit: Boolean(explicit) };
  }
  const slot = slotValue(argValue(argv, '--slot') ?? env.LIVE_STACK_SLOT) ?? (fnv1a(slug) % 8) + 1;
  return {
    slug,
    slot,
    database: `nodus_night_${slug.replaceAll('-', '_')}`,
    redisDb: 1 + slot,
    ports: {
      api: CANONICAL.ports.api + slot * 10,
      gateway: CANONICAL.ports.gateway + slot * 10,
      web: CANONICAL.ports.web + slot * 10,
    },
    isDefault: false,
    explicit: Boolean(explicit),
  };
}

/** Переписать database в PostgreSQL URL, сохранив auth/host/query. URL —
 *  единственный надёжный разбор: regexp по `/nodus` путал уже изолированные
 *  `nodus_night_<slug>` и query-параметры. */
export function replaceDatabaseName(url, database) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}
