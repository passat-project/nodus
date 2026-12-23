// Импорт с .ts-расширением осознанно: dev-режим запускает исходники напрямую
// (Node 24 type stripping), а tsc при сборке переписывает расширение на .js
// (rewriteRelativeImportExtensions).
import { loadGatewayConfig } from './config.ts';
import { createGatewayServer } from './gateway-server.ts';
import { PgMembershipStore } from './membership.ts';
import { PRESENCE_ONLINE_KEY_PREFIX, type PresenceOnlineStore } from './presence.ts';
import { createGatewayRedis } from './redis-connection.ts';
import { createTokenRevokedChecker } from './revoked.ts';
import { registerUnhandledRejectionHandler } from './unhandled-rejection.ts';

// Фоновая ошибка не должна завершать процесс gateway (AUD-018): пишем error
// и продолжаем; uncaughtException не перехватываем.
registerUnhandledRejectionHandler((message, error) => {
  console.error(`gateway: ${message}`, error);
});

const config = loadGatewayConfig();
const store = new PgMembershipStore(config.DATABASE_URL);
const redis = createGatewayRedis(config.REDIS_URL);
// Стоп-лист хендшейка — на ОТДЕЛЬНОМ неблокирующем соединении: fanout-client
// занят XREADGROUP BLOCK, проверка на нём ждала бы остаток блокировки.
const authRedis = createGatewayRedis(config.REDIS_URL, 'gateway:auth', {
  enableOfflineQueue: false,
  commandTimeout: 300,
});
// Зеркало активного присутствия `online` поверх неблокирующего `authRedis` (#1624):
// ошибки Redis глотаются (fail-open — Web Push переходит на базовый grace period).
const presenceOnlineStore: PresenceOnlineStore = {
  markOnline(userId, ttlSec) {
    void authRedis
      .set(`${PRESENCE_ONLINE_KEY_PREFIX}${userId}`, '1', 'EX', ttlSec)
      .catch(() => undefined);
  },
  clearOnline(userId) {
    void authRedis.del(`${PRESENCE_ONLINE_KEY_PREFIX}${userId}`).catch(() => undefined);
  },
};
const gateway = createGatewayServer({
  jwtSecret: config.JWT_SECRET,
  store,
  redis,
  isTokenRevoked: createTokenRevokedChecker(authRedis),
  presenceOnlineStore,
});

gateway.httpServer.listen(config.GATEWAY_PORT, '0.0.0.0', () => {
  void gateway
    .startFanout()
    .then(() => {
      console.log(`gateway: слушает порт ${config.GATEWAY_PORT}, fanout активен`);
    })
    .catch((error: unknown) => {
      console.error('gateway: fanout не стартовал:', error);
      process.exitCode = 1;
      void shutdown('STARTUP_FAILED');
    });
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`gateway: ${signal}, останавливаюсь`);
  await gateway.close();
  redis.disconnect();
  authRedis.disconnect();
  await store.close();
}
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
