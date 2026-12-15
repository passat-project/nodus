import type { InjectionToken } from '@nestjs/common';
import type { ActorToken, AuthUser } from '@nodus/contracts';

/**
 * Порт серверного разворота динамических субъектов фильтров (#1319, ADR-0012):
 * переводит токены `me`, `user`, `department` (с/без подотделов), `department_head`
 * и `role` в актуальные списки UUID сотрудников и управленческих подразделений.
 */
export const FILTER_ACTOR_RESOLVER: InjectionToken = 'FILTER_ACTOR_RESOLVER';

/** Результат пакетного разворота токенов субъектов. */
export interface ResolvedActorResult {
  /** Ключ `actorTokenKey(token)` → массив актуальных `user.id`. */
  userIdsByToken: ReadonlyMap<string, readonly string[]>;
  /** Ключ `actorTokenKey(token)` → массив `department.id` (для фильтров по подразделению). */
  deptIdsByToken: ReadonlyMap<string, readonly string[]>;
}

/** Пустой результат разворота (удобен, когда в дереве нет токенов субъектов). */
export const EMPTY_RESOLVED_ACTORS: ResolvedActorResult = {
  userIdsByToken: new Map(),
  deptIdsByToken: new Map(),
};

export interface FilterActorResolver {
  /** Разворачивает пачку `ActorToken` батчем (1 CTE по отделам + 1 запрос по ролям). */
  resolveTokens(actor: AuthUser, tokens: readonly ActorToken[]): Promise<ResolvedActorResult>;
}
