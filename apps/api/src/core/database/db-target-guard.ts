/**
 * Предохранитель мутирующих Prisma CLI-команд на защищённой БД `nodus`:
 * блокирует интерактивные и ad-hoc команды (`migrate dev/reset/push`,
 * `db execute/push/seed`), если `DATABASE_URL` указывает на имя ПРОД-БД `nodus`
 * без явного `ALLOW_PROD_DB=1`. Песочница использует `nodus_night` через
 * live-stack, прод-выкатка — `migrate deploy` в контейнере.
 *
 * `migrate deploy`, `generate`, `status`, `diff` не блокируются: это штатные
 * пути выкатки и проверки. В CI (`CI=true`) проверка отключена: там БД —
 * эфемерный сервис-контейнер.
 */

const MUTATING_COMMANDS: readonly (readonly [string, string])[] = [
  ['migrate', 'dev'],
  ['migrate', 'reset'],
  ['migrate', 'push'],
  ['db', 'execute'],
  ['db', 'push'],
  ['db', 'seed'],
];

/** Признак CI: там БД — эфемерный сервис-контейнер, прод не затрагивается. */
export function isCiEnvironment(env: NodeJS.ProcessEnv | undefined): boolean {
  return env?.CI === 'true' || env?.CI === '1';
}

/** Имя БД из URL (без параметров); null — URL не разобрался. */
export function databaseName(url: string): string | null {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.replace(/^\//, '');
    return name || null;
  } catch {
    return null;
  }
}

/** Опасная команда Prisma: первые два не-флаговых токена argv. */
export function isMutatingPrismaCommand(argv: readonly string[]): boolean {
  const tokens = argv.filter((token) => !token.startsWith('-')).slice(0, 2);
  return MUTATING_COMMANDS.some(([command, sub]) => tokens[0] === command && tokens[1] === sub);
}

/**
 * Проверка цели: возвращает текст ошибки для блокировки или null.
 * `ALLOW_PROD_DB=1` — осознанный обход (только для владельца/аварий).
 */
export function assertSafeDbTarget(params: {
  url: string;
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
}): string | null {
  // В CI БД — сервис-контейнер GitHub Actions (тоже называется `nodus`),
  // живёт минуты и удаляется вместе с джобом: прод там недостижим.
  if (isCiEnvironment(params.env)) return null;
  if (databaseName(params.url) !== 'nodus') return null;
  if (!isMutatingPrismaCommand(params.argv)) return null;
  if (params.env?.ALLOW_PROD_DB === '1') return null;
  return [
    'STOP: DATABASE_URL указывает на имя ПРОД-БД «nodus».',
    'Мутирующие Prisma-команды на «nodus» заблокированы. Для песочницы используй nodus_night',
    '(pnpm live-stack up), для выкатки — migrate deploy в контейнере.',
    'Осознанный обход: ALLOW_PROD_DB=1.',
  ].join(' ');
}
