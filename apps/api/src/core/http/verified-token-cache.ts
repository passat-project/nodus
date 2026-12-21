/**
 * Символ и тип кэша результата верификации access-JWT в пределах одного HTTP-запроса (#1706).
 * Позволяет переиспользовать результат проверки подписи и `RevokedUsersStore` между
 * `onRequest`-хуком rate-limit и `JwtAuthGuard`, исключая двойной Redis/PG RTT.
 */
export const REQUEST_VERIFIED_TOKEN_KEY = Symbol('nodus.verifiedAccessToken');

export interface VerifiedAccessTokenPayload {
  sub: string;
  email: string;
  displayName: string;
  permissions: readonly string[];
  sid?: string;
  iat?: number;
}

export interface RequestVerifiedTokenCache {
  token: string;
  payload?: VerifiedAccessTokenPayload;
  error?: Error;
}
