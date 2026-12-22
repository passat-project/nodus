import { execFileSync } from 'node:child_process';

import { sanitizeEnv } from './prod-deploy-io.mjs';

/** Собственные репозитории образов Nodus, участвующие в ротации на прод-хосте (#1777). */
export const OWN_IMAGE_REPOS = [
  'nodus-web',
  'nodus-api',
  'nodus-gateway',
  'nodus-ocr',
  'nodus-postgres',
];

/** Число сохраняемых последних версий каждого образа (текущая + 2 прошлые для быстрого отката). */
export const DEFAULT_KEEP_IMAGE_COUNT = 3;

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Сравнивает semver X.Y.Z: true, если `a >= b` (чтобы не запускать очистку при откате, #1777). */
export function isVersionAtLeast(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return true;
}

/**
 * Собирает защищённый список ссылок для автоочистки: текущий деплой + предыдущая
 * версия портала (`web`/`api`/`gateway`) и предыдущие теги infra-образов (`postgres`/`ocr`),
 * чтобы после переката с отката предыдущая версия для возврата гарантированно не удалилась (#1777).
 */
export function buildProtectedImageRefs({
  registry,
  deployServices = [],
  previous = '',
  env = {},
}) {
  const normalizedRegistry = String(registry ?? '').replace(/\/+$/, '');
  const refs = new Set(deployServices.map((svc) => svc.ref).filter(Boolean));
  if (normalizedRegistry && SEMVER.test(previous)) {
    for (const name of ['nodus-web', 'nodus-api', 'nodus-gateway']) {
      refs.add(`${normalizedRegistry}/${name}:${previous}`);
    }
  }
  if (normalizedRegistry) {
    for (const image of ['postgres', 'ocr']) {
      const prevTag = String(env[`NODUS_${image.toUpperCase()}_TAG`] ?? '').trim();
      if (prevTag) refs.add(`${normalizedRegistry}/nodus-${image}:${prevTag}`);
    }
  }
  return [...refs];
}

/**
 * Чистый отбор устаревших тегов собственных образов Nodus для удаления (#1777).
 *
 * Гарантии безопасности:
 * - рассматриваются ТОЛЬКО указанные 5 репозиториев внутри `registry` (сторонние образы не затрагиваются);
 * - теги из `activeRefs` (текущий деплой / предыдущая версия отката) всегда сохраняются;
 * - внутри каждого репозитория сохраняются `keepCount` самых свежих образов по `createdMs`
 *   (при отсутствии даты — не удаляются, fail-safe);
 * - строки `<none>` пропускаются (убираются без риска задеть живые digest-ссылки).
 */
export function selectObsoleteNodusImages({
  images,
  registry,
  activeRefs = [],
  keepCount = DEFAULT_KEEP_IMAGE_COUNT,
}) {
  const normalizedRegistry = String(registry ?? '').replace(/\/+$/, '');
  if (!normalizedRegistry || keepCount < 1) return [];

  const allowedRepos = new Set(OWN_IMAGE_REPOS.map((name) => `${normalizedRegistry}/${name}`));
  const protectedRefs = new Set(activeRefs.map((ref) => String(ref).trim()).filter(Boolean));

  /** @type {Map<string, Array<{ ref: string; createdMs: number }>>} */
  const byRepo = new Map();
  const seenRefs = new Set();

  for (const item of images) {
    const repo = String(item?.repo ?? '').trim();
    const tag = String(item?.tag ?? '').trim();
    if (!allowedRepos.has(repo) || !tag || tag === '<none>') continue;

    const ref = `${repo}:${tag}`;
    if (seenRefs.has(ref)) continue;
    seenRefs.add(ref);

    const createdMs = Number(item?.createdMs);
    if (!Number.isFinite(createdMs)) continue;

    const list = byRepo.get(repo) ?? [];
    list.push({ ref, createdMs });
    byRepo.set(repo, list);
  }

  const remove = [];
  for (const [, list] of byRepo) {
    list.sort((a, b) => b.createdMs - a.createdMs || b.ref.localeCompare(a.ref));
    const kept = new Set();
    for (const entry of list) {
      if (protectedRefs.has(entry.ref)) kept.add(entry.ref);
    }
    for (const entry of list) {
      if (kept.size >= keepCount) break;
      kept.add(entry.ref);
    }
    for (const entry of list) {
      if (!kept.has(entry.ref)) remove.push(entry.ref);
    }
  }
  return remove;
}

/**
 * Читает локальные образы Nodus из Docker с точным RFC3339-временем создания
 * (через `docker image inspect`), отбирает устаревшие и удаляет их без `-f`.
 * Ошибки не валят успешную выкатку — только выводят предупреждение.
 */
export function pruneOldNodusImages({
  registry,
  activeRefs = [],
  keepCount = DEFAULT_KEEP_IMAGE_COUNT,
  exec = execFileSync,
  log = console,
}) {
  const normalizedRegistry = String(registry ?? '').replace(/\/+$/, '');
  if (!normalizedRegistry) return { removed: [], failed: [] };

  const dockerEnv = sanitizeEnv();
  let rawList;
  try {
    rawList = exec('docker', ['images', '--format', '{{.Repository}}\t{{.Tag}}\t{{.ID}}'], {
      encoding: 'utf8',
      env: dockerEnv,
    });
  } catch (error) {
    log.warn(`prod-deploy: автоочистка старых образов пропущена: ${error.message}`);
    return { removed: [], failed: [] };
  }

  const allowedRepos = new Set(OWN_IMAGE_REPOS.map((name) => `${normalizedRegistry}/${name}`));
  const seenRefs = new Set();
  const candidates = [];
  for (const line of String(rawList).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [repo = '', tag = '', id = ''] = line.split('\t');
    if (!allowedRepos.has(repo) || !tag || tag === '<none>' || !id) continue;
    const ref = `${repo}:${tag}`;
    if (seenRefs.has(ref)) continue;
    seenRefs.add(ref);
    candidates.push({ repo, tag, ref });
  }
  if (candidates.length === 0) return { removed: [], failed: [] };

  const createdByRef = new Map();
  try {
    const rawCreated = exec(
      'docker',
      ['image', 'inspect', '--format', '{{.Created}}', ...candidates.map((c) => c.ref)],
      { encoding: 'utf8', env: dockerEnv },
    );
    const lines = String(rawCreated).trimEnd().split(/\r?\n/);
    for (let i = 0; i < candidates.length && i < lines.length; i++) {
      const ms = Date.parse(lines[i].trim());
      if (Number.isFinite(ms)) createdByRef.set(candidates[i].ref, ms);
    }
  } catch (error) {
    log.warn(`prod-deploy: не удалось прочитать даты образов для автоочистки: ${error.message}`);
    return { removed: [], failed: [] };
  }

  const obsolete = selectObsoleteNodusImages({
    images: candidates
      .filter((c) => createdByRef.has(c.ref))
      .map((c) => ({ repo: c.repo, tag: c.tag, createdMs: createdByRef.get(c.ref) })),
    registry: normalizedRegistry,
    activeRefs,
    keepCount,
  });

  const removed = [];
  const failed = [];
  for (const ref of obsolete) {
    try {
      // Без `-f`: Docker сам откажется удалять образ, если на него ссылается любой контейнер.
      exec('docker', ['image', 'rm', ref], { stdio: 'pipe', env: dockerEnv });
      removed.push(ref);
    } catch {
      failed.push(ref);
    }
  }
  if (removed.length > 0) {
    log.log(`prod-deploy: удалены старые образы Nodus (${removed.length}): ${removed.join(', ')}`);
  }
  if (failed.length > 0) {
    log.warn(
      `prod-deploy: не удалось удалить образы (возможно, используются): ${failed.join(', ')}`,
    );
  }
  return { removed, failed };
}
