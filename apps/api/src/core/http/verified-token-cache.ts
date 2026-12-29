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
  /** Признак активного «Режима администратора» в токене (#2018). */
  adm?: true;
  /** Момент окончания режима администратора (unix seconds, #2018). */
  admExp?: number;
  /** Признак серверного надзора в активном режиме администратора (#2018). */
  admSup?: true;
}

export interface RequestVerifiedTokenCache {
  token: string;
  payload?: VerifiedAccessTokenPayload;
  error?: Error;
}
