// Чистые функции выкатки прода (#565, #1221, ADR-0036): разбор и правка `.env`,
// проверка абсолютности путей, валидация профилей (в т.ч. `caddy`), сборка
// аргументов compose и смока. Без fs и процессов — для юнит-тестов.

/** Базовые контейнеры портала, здоровье которых обязательно на каждой выкатке (#1264). */
const CORE_HEALTH_CONTAINERS = [
  'nodus_postgres',
  'nodus_redis',
  'nodus_minio',
  'nodus_gotenberg',
  'nodus_web',
  'nodus_api',
  'nodus_gateway',
];

/**
 * Список собственных GHCR-образов Nodus (с меткой `org.opencontainers.image.revision`),
 * которые нужно забрать, сверить по коммиту и запинить по RepoDigest для данной выкатки (#1264).
 * Параметр `composeProdText` позволяет безопасно откатываться на старые теги до появления
 * отдельных образов `nodus-postgres` / `nodus-ocr`.
 */
export function resolveDeployServices(profiles = [], composeProdText) {
  const hasServiceImage = (imageName) =>
    typeof composeProdText !== 'string' || composeProdText.includes(`nodus-${imageName}:`);
  // Новый compose.prod.yaml (#1324) тегирует инфраструктурные образы
  // content-hash'ем (`NODUS_POSTGRES_TAG`/`NODUS_OCR_TAG`), а не NODUS_VERSION.
  const hasInfraTag = (image) =>
    typeof composeProdText === 'string' &&
    composeServiceUsesVar(composeProdText, image, `NODUS_${image.toUpperCase()}_TAG`);
  const services = [
    { container: 'nodus_web', image: 'web', composeService: 'web', kind: 'portal' },
    { container: 'nodus_api', image: 'api', composeService: 'api', kind: 'portal' },
    { container: 'nodus_gateway', image: 'gateway', composeService: 'gateway', kind: 'portal' },
  ];
  if (hasServiceImage('postgres')) {
    services.push({
      container: 'nodus_postgres',
      image: 'postgres',
      composeService: 'postgres',
      kind: 'infra',
      tagVar: hasInfraTag('postgres') ? 'NODUS_POSTGRES_TAG' : null,
    });
  }
  if (profiles.includes('ai-ocr') && hasServiceImage('ocr')) {
    services.push({
      container: 'nodus_ocr',
      image: 'ocr',
      composeService: 'ocr',
      kind: 'infra',
      tagVar: hasInfraTag('ocr') ? 'NODUS_OCR_TAG' : null,
    });
  }
  return services;
}

/** Рефы образов выкатки: инфраструктурные — по content-hash тегу (#1324),
 *  портальные (и старые infra-теги до перехода) — по версии релиза. */
export function resolveServiceRefs({ registry, target, services, infraTags = {} }) {
  return services.map((service) => {
    let refTag = target;
    if (service.tagVar) {
      if (!infraTags[service.image]) {
        throw new Error(
          `внутренняя ошибка: для инфраструктурного образа ${service.image} не вычислен ${service.tagVar}`,
        );
      }
      refTag = infraTags[service.image];
    }
    return {
      ...service,
      ref: `${registry}/nodus-${service.image}:${refTag}`,
    };
  });
}

/** Разбор `.env` в объект: `KEY=value`, кавычки снимаются, комментарии пропускаются. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    out[key] = unquote(line.slice(at + 1).trim());
  }
  return out;
}

/** Замена значения в `.env` с сохранением остальных строк; нет ключа — добавить. */
export function replaceEnvValue(text, key, value) {
  const lines = String(text ?? '').split('\n');
  const pattern = new RegExp(`^\\s*${escapeRe(key)}\\s*=`);
  const hits = lines.filter((line) => pattern.test(line));
  if (hits.length > 1) throw new Error(`в .env несколько строк ${key} — оставьте одну`);
  const next = `${key}=${value}`;
  if (hits.length === 0) {
    const body = String(text ?? '');
    return `${body}${body.endsWith('\n') || body === '' ? '' : '\n'}${next}\n`;
  }
  return lines.map((line) => (pattern.test(line) ? next : line)).join('\n');
}

/** Абсолютный путь хоста: `D:/…`, `D:\…` или `/…`. */
export function isAbsoluteHostPath(value) {
  return /^[A-Za-z]:[\\/]/.test(String(value ?? '')) || String(value ?? '').startsWith('/');
}

/** Разбор списка профилей из `COMPOSE_PROFILES` (через запятую, без пустых). */
export function parseProfiles(raw) {
  return String(raw ?? '')
    .split(',')
    .map((profile) => profile.trim())
    .filter(Boolean);
}

/**
 * Проверка обязательных параметров боевого `.env` до запуска docker compose.
 * Возвращает нормализованный список профилей или бросает понятную ошибку.
 * При включённом профиле `ai-stt` и `STT_DEVICE=cuda` печатает предупреждение,
 * что в `nodus_stt` GPU отключён по умолчанию (`NVIDIA_VISIBLE_DEVICES=void` без `devices`)
 * и требуется `STT_DEVICE=cpu` (либо отдельный compose override с пробросом GPU).
 */
export function validateProdEnv(env, envPath, { warn = console.warn } = {}) {
  if (!isAbsoluteHostPath(env.NODUS_DESKTOP_DIR)) {
    throw new Error(
      `в ${envPath} NODUS_DESKTOP_DIR «${env.NODUS_DESKTOP_DIR ?? ''}» не абсолютный: относительный путь резолвится от каталога compose-проекта и молча ломает раздачу оболочки (#560)`,
    );
  }
  const profiles = parseProfiles(env.COMPOSE_PROFILES);
  if (profiles.length === 0) {
    throw new Error(
      `в ${envPath} не задан COMPOSE_PROFILES (например office,tunnel или office,caddy) — профили прода задаются явно`,
    );
  }
  if (profiles.includes('caddy')) {
    if (!isAbsoluteHostPath(env.NODUS_CADDYFILE)) {
      throw new Error(
        `в ${envPath} при профиле caddy требуется абсолютный NODUS_CADDYFILE (например /srv/nodus/caddy/Caddyfile) — относительный путь разъезжается с каталогом kit (#1221)`,
      );
    }
    const webBind = String(env.NODUS_WEB_BIND ?? '').trim();
    if (webBind !== '' && webBind !== '127.0.0.1' && webBind !== '::1') {
      throw new Error(
        `в ${envPath} при профиле caddy NODUS_WEB_BIND должен быть 127.0.0.1 (или пусто для дефолта compose.prod.yaml), иначе порт web открывается в LAN в обход Caddy и UFW (#1221)`,
      );
    }
  }
  const sttDevice = String(env.STT_DEVICE ?? '')
    .trim()
    .toLowerCase();
  if (profiles.includes('ai-stt') && sttDevice === 'cuda') {
    const oomNote = profiles.includes('ai-search')
      ? ' (рядом с ai-search на GPU с 6 ГБ VRAM также высок риск CUDA OOM)'
      : '';
    warn(
      `prod-deploy: в ${envPath} включён профиль ai-stt с STT_DEVICE=cuda, но GPU в nodus_stt отключён (NVIDIA_VISIBLE_DEVICES=void без devices)${oomNote} — требуется STT_DEVICE=cpu (или отдельный compose override с GPU)`,
    );
  }
  return profiles;
}

/**
 * Контейнеры, чьё состояние `healthy` обязательно до перехода к смоку (#1264, #1269).
 * При переданном `composeBaseText` каждый опциональный/новый сервис (`gotenberg`, `caddy`,
 * `ocr`, `stt`, `embed`, `rerank`) включается только если в `docker-compose.yml` этого тега
 * действительно есть секция сервиса с `healthcheck:` — исключает зависание на 240 с при откате.
 */
export function resolveHealthContainers(
  profiles = [],
  { hasGotenbergHealth, composeBaseText } = {},
) {
  const hasHealth = (serviceName, explicit) => {
    if (typeof explicit === 'boolean') return explicit;
    if (typeof composeBaseText === 'string') {
      return hasServiceHealthcheck(composeBaseText, serviceName);
    }
    return true;
  };
  const containers = hasHealth('gotenberg', hasGotenbergHealth)
    ? CORE_HEALTH_CONTAINERS.slice()
    : CORE_HEALTH_CONTAINERS.filter((name) => name !== 'nodus_gotenberg');
  if (profiles.includes('caddy') && hasHealth('caddy')) containers.push('nodus_caddy');
  if (profiles.includes('ai-ocr') && hasHealth('ocr')) containers.push('nodus_ocr');
  if (profiles.includes('ai-stt') && hasHealth('stt')) containers.push('nodus_stt');
  if (profiles.includes('ai-search')) {
    if (hasHealth('embed')) containers.push('nodus_embed');
    if (hasHealth('rerank')) containers.push('nodus_rerank');
  }
  return containers;
}

/** Аргументы запуска `prod-smoke.mjs` с учётом CLI-флагов, `NODUS_PUBLIC_URL`, `APP_PUBLIC_URL` и `NODUS_DOMAIN` (W17-26). */
export function buildSmokeArgs({
  smokePath,
  smokeBase,
  envPublicUrl,
  envAppPublicUrl,
  envDomain,
  envApiPort,
  allowNoDesktop = false,
}) {
  const args = [smokePath];
  const domainFallback = String(envDomain ?? '').trim()
    ? `https://${String(envDomain)
        .trim()
        .replace(/^https?:\/\//i, '')}`
    : '';
  const resolvedBase = String(
    smokeBase || envPublicUrl || envAppPublicUrl || domainFallback,
  ).trim();
  if (!resolvedBase) {
    throw new Error(
      'не задан публичный URL портала для смока: укажите --smoke-base или NODUS_PUBLIC_URL / APP_PUBLIC_URL / NODUS_DOMAIN в .env',
    );
  }
  args.push('--base', resolvedBase);
  const resolvedApiPort = String(envApiPort || '3001').trim();
  args.push('--api', `http://127.0.0.1:${resolvedApiPort}`);
  if (allowNoDesktop) args.push('--allow-no-desktop');
  return args;
}

/** Аргументы `docker compose` для прод-каталога и kit'а версии. */
export function buildComposeArgs({ prodDir, kitDir, profiles = [] }) {
  const args = [
    '-p',
    'nodus',
    '--project-directory',
    prodDir,
    '--env-file',
    joinPath(prodDir, '.env'),
    '-f',
    joinPath(kitDir, 'docker-compose.yml'),
    '-f',
    joinPath(kitDir, 'compose.prod.yaml'),
  ];
  for (const profile of profiles) args.push('--profile', profile);
  return args;
}

/**
 * План команд `docker compose pull` для выкатки прода (#1269):
 * - при `--current` (перезапуск после ребута): только `pull --policy missing` (best-effort);
 * - при `--version`: сначала явный `pull --policy always` собственных образов Nodus из GHCR
 *   (fail-fast, обходит `pull_policy: missing` в `compose.prod.yaml` при локальной коллизии тега),
 *   затем `pull --policy missing` для сторонних образов активных профилей (`embed`/`rerank`/`stt`/`gotenberg`),
 *   чтобы локально собранный `NODUS_CADDY_IMAGE=nodus-caddy-cf:2.10` не валил выкатку ошибкой `pull access denied`.
 */
export function buildPullCommands(services = [], { current = false } = {}) {
  if (current) return [['pull', '--policy', 'missing']];
  const ownServices = services.map((s) => s.composeService);
  return [
    ...(ownServices.length > 0 ? [['pull', '--policy', 'always', ...ownServices]] : []),
    ['pull', '--policy', 'missing'],
  ];
}

/** Базовые образы портала, чьи пины в `digests.json` обязательны даже на старых релизах (#1264). */
const CORE_PINNED_IMAGES = new Set(['web', 'api', 'gateway']);

/** Выделяет YAML-блок сервиса `serviceName` строго внутри корневой секции `services:` compose-файла. */
function extractServiceBlock(composeText, serviceName) {
  const normalized = String(composeText ?? '').replace(/\r\n/g, '\n');
  const servicesMatch = /^services:\s*$/m.exec(normalized);
  if (!servicesMatch) return null;
  const afterServices = normalized.slice(servicesMatch.index + servicesMatch[0].length);
  const nextRoot = afterServices.search(/^[A-Za-z0-9_-]+:\s*$/m);
  const servicesSection = nextRoot === -1 ? afterServices : afterServices.slice(0, nextRoot);
  const serviceHeader = new RegExp(`^  ${escapeRe(serviceName)}:\\s*$`, 'm');
  const match = serviceHeader.exec(servicesSection);
  if (!match) return null;
  const afterHeader = servicesSection.slice(match.index + match[0].length);
  const nextService = afterHeader.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  return nextService === -1 ? afterHeader : afterHeader.slice(0, nextService);
}

/** Проверяет наличие секции сервиса `serviceName` внутри `services:` в `docker-compose.yml` (#1269). */
export function hasComposeService(composeText, serviceName) {
  return extractServiceBlock(composeText, serviceName) !== null;
}

/** Проверяет, что `image:` сервиса использует переменную `${varName…}` (#1324).
 *  Поиск строго в блоке сервиса: комментарий/другой сервис не должен
 *  включать content-hash-режим. */
export function composeServiceUsesVar(composeText, serviceName, varName) {
  const block = extractServiceBlock(composeText, serviceName);
  if (block === null) return false;
  const image = /^ {4}image:\s*(.+)$/m.exec(block);
  return image !== null && image[1].includes(`\${${varName}`);
}

/**
 * Проверяет наличие блока `healthcheck:` строго внутри секции указанного сервиса
 * в `docker-compose.yml` (#1264). Не срабатывает ложно на `GOTENBERG_URL: http://gotenberg:3000`
 * или чужие `healthcheck:` выше/ниже по файлу — гарантирует безопасный откат на `v0.24.1`.
 */
export function hasServiceHealthcheck(composeText, serviceName) {
  const serviceBlock = extractServiceBlock(composeText, serviceName);
  return serviceBlock !== null && /^ {4}healthcheck:\s*$/m.test(serviceBlock);
}

/**
 * Сверяет фактические RepoDigests образов с уже сохранённым `digests.json` (#1264).
 * Для базовых образов (`web`, `api`, `gateway`) требует наличие пина жёстко;
 * для дополнительных (`postgres`, `ocr`), которых могло не быть в старом `digests.json`
 * (откат на `v0.24.1` или включение `ai-ocr` на существующем kitDir), сверяет только
 * при наличии ключа (их коммит уже проверен `verifyImages`), иначе пропускает для дозаписи.
 */
export function verifyDigestMap({ pinned, actual, services, target }) {
  for (const { image } of services) {
    if (!actual[image]) {
      throw new Error(
        `digest ${image}:${target} не прочитан (пин «${pinned[image] || '—'}», сейчас «—») — сверка невозможна, выкатка остановлена`,
      );
    }
    if (!pinned[image]) {
      if (CORE_PINNED_IMAGES.has(image)) {
        throw new Error(
          `digest ${image}:${target} не прочитан (пин «—», сейчас «${actual[image]}») — сверка невозможна, выкатка остановлена`,
        );
      }
      continue;
    }
    if (digestHash(pinned[image]) !== digestHash(actual[image])) {
      throw new Error(
        `образ ${image}:${target} подменён в registry (${actual[image]} вместо ${pinned[image]}) — выкатка остановлена`,
      );
    }
  }
}

/**
 * Мержит новые RepoDigests поверх существующего `digests.json` без перезаписи старых пинов (#1264).
 * Возвращает `{ next, changed }`, чтобы `pinDigests` дописывал недостающие ключи (напр. `postgres`/`ocr`).
 */
export function mergeDigestMap({ existing, actual, services }) {
  const missing = services.filter(({ image }) => !actual[image]).map(({ image }) => image);
  if (missing.length > 0) {
    throw new Error(
      `digest образов не прочитан (${missing.join(', ')}) — пин не записан, выкатка не принята`,
    );
  }
  const base = existing ? { ...existing } : {};
  let changed = !existing;
  for (const { image } of services) {
    if (!base[image]) {
      base[image] = actual[image];
      changed = true;
    }
  }
  return { next: base, changed };
}

function digestHash(value) {
  return String(value).split('@').pop();
}

function joinPath(dir, name) {
  return `${String(dir).replace(/[\\/]+$/, '')}/${name}`;
}

function unquote(value) {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
