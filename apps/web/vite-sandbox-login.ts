import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

/**
 * Dev-only middleware песочницы live-stack (`/__sandbox/login`, #1886):
 * позволяет встроенному браузеру-агенту и владельцу входить в локальную
 * песочницу (`127.0.0.1:4173`) без передачи паролей в промпт и без обхода
 * авторизации в `apps/api`.
 *
 * Гарантии безопасности:
 * - `apply: 'serve'` — в прод-бандл (`vite build`) плагин физически не попадает.
 * - Активируется ТОЛЬКО при `NODUS_SANDBOX_DEV_LOGIN=1` и `NODE_ENV !== 'production'`.
 * - Принимает запросы ТОЛЬКО с loopback-адреса клиента (`127.0.0.1` / `::1`).
 * - Обращается ТОЛЬКО к loopback `apiTarget` (защита от SSRF).
 * - Использует фиксированный allowlist тестовых пользователей из `tests/e2e/e2e-users.json`
 *   и проходит штатный `POST /api/v1/auth/login` с настоящей проверкой пароля в API.
 */

const E2E_USERS_PATH = fileURLToPath(new URL('../../tests/e2e/e2e-users.json', import.meta.url));

const LOOPBACK_REMOTE = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Алиасы query-параметра `?as=` → ключ в `tests/e2e/e2e-users.json` (Map защищает от прототипных ключей). */
const USER_ALIASES = new Map<string, 'nightA' | 'nightB' | 'admin' | 'second'>([
  ['night-a', 'nightA'],
  ['nightA', 'nightA'],
  ['night-b', 'nightB'],
  ['nightB', 'nightB'],
  ['admin', 'admin'],
  ['second', 'second'],
]);

/** Маска всех управляющих символов ASCII (C0 + DEL), включая `\t`, `\r`, `\n`. */
// eslint-disable-next-line no-control-regex -- намеренная фильтрация всех C0/DEL-байтов в Location
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

interface SandboxCredential {
  email: string;
  password: string;
}

type SandboxUsersMap = Partial<Record<'nightA' | 'nightB' | 'admin' | 'second', SandboxCredential>>;

/** Безопасный относительный редирект: только один ведущий `/`, без C0/DEL/open-redirect, канонизация в ASCII. */
export function sanitizeSandboxNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/home';
  if (CONTROL_CHARS_RE.test(raw)) return '/home';
  try {
    const parsed = new URL(raw, 'http://sandbox.local');
    if (
      parsed.origin !== 'http://sandbox.local' ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return '/home';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/home';
  }
}

/** Разрешённый loopback URL API (http://127.0.0.1|localhost|::1[:port]), иначе `null`. */
export function resolveLoopbackApiOrigin(apiTarget: string): string | null {
  try {
    const parsed = new URL(apiTarget);
    if (parsed.protocol !== 'http:') return null;
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Проверяет, что запрос пришёл с локального loopback-интерфейса. */
export function isLoopbackRemote(remoteAddress: string | undefined): boolean {
  return Boolean(remoteAddress && LOOPBACK_REMOTE.has(remoteAddress));
}

/** Загружает креды выбранного алиаса из `tests/e2e/e2e-users.json`. */
export function loadSandboxUser(
  alias: string,
  readUsersFile: () => string = () => readFileSync(E2E_USERS_PATH, 'utf8'),
): SandboxCredential | null {
  const key = USER_ALIASES.get(alias);
  if (!key) return null;
  const parsed = JSON.parse(readUsersFile()) as SandboxUsersMap;
  const entry = parsed[key];
  if (!entry || typeof entry.email !== 'string' || typeof entry.password !== 'string') {
    return null;
  }
  return entry;
}

/** Извлекает заголовки `Set-Cookie` из Fetch Response. */
function extractSetCookies(headers: Headers): string[] {
  const withHelper = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withHelper.getSetCookie === 'function') {
    return withHelper.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

/** Отправляет краткий текстовый ответ без кэширования. */
function sendText(res: ServerResponse, status: number, message: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(message);
}

export interface SandboxLoginDeps {
  fetchImpl?: typeof fetch;
  readUsersFile?: () => string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Создаёт HTTP-обработчик маршрута `/__sandbox/login` для Vite dev-сервера.
 * Выполняет штатный логин через локальный API и редиректит браузер с `Set-Cookie`.
 */
export function createSandboxLoginMiddleware(
  apiTarget: string,
  deps: SandboxLoginDeps = {},
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const readUsersFile = deps.readUsersFile;

  return (req, res, next) => {
    const rawUrl = req.url ?? '';
    const pathname = rawUrl.split('?')[0];
    if (pathname !== '/__sandbox/login') {
      next();
      return;
    }

    if (req.method !== 'GET') {
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    if (!isLoopbackRemote(req.socket?.remoteAddress)) {
      sendText(res, 403, 'Sandbox dev login is loopback-only');
      return;
    }

    const apiOrigin = resolveLoopbackApiOrigin(apiTarget);
    if (!apiOrigin) {
      sendText(res, 403, 'Sandbox dev login requires loopback API target');
      return;
    }

    const params = new URL(rawUrl, 'http://127.0.0.1').searchParams;
    const alias = params.get('as') ?? 'night-a';
    const nextPath = sanitizeSandboxNext(params.get('next'));
    const user = loadSandboxUser(alias, readUsersFile);
    if (!user) {
      sendText(res, 400, `Unknown sandbox user alias: ${alias}`);
      return;
    }

    void fetchImpl(`${apiOrigin}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }),
      signal: AbortSignal.timeout(10_000),
    })
      .then((apiRes) => {
        if (!apiRes.ok) {
          sendText(res, 502, `Sandbox login API rejected request (HTTP ${apiRes.status})`);
          return;
        }
        const cookies = extractSetCookies(apiRes.headers);
        if (cookies.length === 0) {
          sendText(res, 502, 'Sandbox login API did not return session cookie');
          return;
        }
        res.statusCode = 302;
        res.setHeader('Location', nextPath);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Set-Cookie', cookies);
        res.end();
      })
      .catch(() => {
        sendText(res, 502, 'Sandbox login API is unreachable');
      });
  };
}

/**
 * Vite-плагин автономного dev-входа песочницы (`live-stack up --dev`, #1886).
 * Работает только в `serve` при `NODUS_SANDBOX_DEV_LOGIN=1` и `NODE_ENV !== 'production'`.
 */
export function sandboxLoginAssets(apiTarget: string, deps: SandboxLoginDeps = {}): Plugin {
  const env = deps.env ?? process.env;
  return {
    name: 'nodus-sandbox-login',
    apply: 'serve',
    configureServer(server) {
      if (env.NODUS_SANDBOX_DEV_LOGIN !== '1' || env.NODE_ENV === 'production') {
        return;
      }
      server.middlewares.use(createSandboxLoginMiddleware(apiTarget, deps));
    },
  };
}
