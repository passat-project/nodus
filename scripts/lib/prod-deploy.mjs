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
  const services = [
    { container: 'nodus_web', image: 'web', composeService: 'web' },
    { container: 'nodus_api', image: 'api', composeService: 'api' },
    { container: 'nodus_gateway', image: 'gateway', composeService: 'gateway' },
  ];
  if (hasServiceImage('postgres')) {
    services.push({ container: 'nodus_postgres', image: 'postgres', composeService: 'postgres' });
  }
  if (profiles.includes('ai-ocr') && hasServiceImage('ocr')) {
    services.push({ container: 'nodus_ocr', image: 'ocr', composeService: 'ocr' });
  }
  return services;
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
 */
export function validateProdEnv(env, envPath) {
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
  return profiles;
}

/** Контейнеры, чьё состояние `healthy` обязательно до перехода к смоку (#1264). */
export function resolveHealthContainers(profiles = [], { hasGotenbergHealth = true } = {}) {
  const containers = hasGotenbergHealth
    ? CORE_HEALTH_CONTAINERS.slice()
    : CORE_HEALTH_CONTAINERS.filter((name) => name !== 'nodus_gotenberg');
  if (profiles.includes('caddy')) containers.push('nodus_caddy');
  if (profiles.includes('ai-ocr')) containers.push('nodus_ocr');
  if (profiles.includes('ai-stt')) containers.push('nodus_stt');
  if (profiles.includes('ai-search')) containers.push('nodus_embed', 'nodus_rerank');
  return containers;
}

/** Аргументы запуска `prod-smoke.mjs` с учётом CLI-флагов и `NODUS_PUBLIC_URL`. */
export function buildSmokeArgs({ smokePath, smokeBase, envPublicUrl, allowNoDesktop = false }) {
  const args = [smokePath];
  const resolvedBase = String(smokeBase || envPublicUrl || '').trim();
  if (resolvedBase) args.push('--base', resolvedBase);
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
