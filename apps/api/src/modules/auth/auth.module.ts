import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { FeatureFlagsModule } from '../../core/feature-flags/feature-flags.module.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { AUTH_PROVIDER } from './auth-provider.js';
import { AdminModeConfig } from './admin-mode.config.js';
import { AdminModeController } from './admin-mode.controller.js';
import { AdminModeService } from './admin-mode.service.js';
import { getAuthConfig } from './auth.config.js';
import { AuthController } from './auth.controller.js';
import { AuthRepository } from './auth.repository.js';
import { AuthService } from './auth.service.js';
import { OrgRoleCacheInvalidatorHandler } from './events/org-role-cache-invalidator.handler.js';
import { RoleAccessChangedHandler } from './events/role-access-changed.handler.js';
import { PasswordCredentialEventsHandler } from './events/password-credential-events.handler.js';
import { SessionRevocationEventsHandler } from './events/session-revocation-events.handler.js';
import { UserDeactivatedHandler } from './events/user-deactivated.handler.js';
import { UserEmailChangedHandler } from './events/user-email-changed.handler.js';
import { UserRolesChangedHandler } from './events/user-roles-changed.handler.js';
import { IdentityLoader } from './identity.loader.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { LocalAuthProvider } from './local-auth.provider.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { RefreshGraceCacheService } from './refresh-grace-cache.service.js';
import { RevokedUsersStore } from './revoked-users.store.js';
import { TokenService } from './token.service.js';

/**
 * Модуль auth (ядро): логин, JWT/refresh с ротацией, сессии.
 * AuthProvider — точка расширения (I13): сейчас LocalAuthProvider,
 * Keycloak/LDAP в V2 за тем же токеном. JwtAuthGuard экспортируется —
 * глобальная регистрация (APP_GUARD, первым) в AppModule.
 * Права сотрудника собирает `IdentityLoader` через порт
 * `ROLE_MEMBERSHIP_READER` (ADR-0012, ADR-0034 п. 4).
 */
@Module({
  imports: [
    // Включённые модули в карточке `/auth/me` (Р14 #52).
    FeatureFlagsModule,
    JwtModule.register({
      secret: getAuthConfig().jwtSecret,
      signOptions: { algorithm: 'HS256', expiresIn: getAuthConfig().accessTtlSeconds },
      verifyOptions: { algorithms: ['HS256'] },
    }),
  ],
  controllers: [AuthController, AdminModeController],
  providers: [
    AuthService,
    AdminModeConfig,
    AdminModeService,
    AuthRepository,
    IdentityLoader,
    TokenService,
    JwtAuthGuard,
    // Инвалидация кэша прав регистрируется ПЕРВОЙ — до отзыва токенов в Redis,
    // чтобы немедленный /auth/refresh после 401 уже видел чистую эпоху (#1431).
    OrgRoleCacheInvalidatorHandler,
    UserDeactivatedHandler,
    UserEmailChangedHandler,
    UserRolesChangedHandler,
    RoleAccessChangedHandler,
    PasswordCredentialEventsHandler,
    SessionRevocationEventsHandler,
    LoginThrottleService,
    RefreshGraceCacheService,
    RevokedUsersStore,
    { provide: AUTH_PROVIDER, useClass: LocalAuthProvider },
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
  ],
  exports: [JwtAuthGuard, TokenService, AdminModeService, JwtModule],
})
export class AuthModule {}
