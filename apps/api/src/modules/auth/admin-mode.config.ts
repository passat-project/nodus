import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { parseSupervisionEmails } from '../../core/http/admin-supervision-emails.js';
import {
  isIpAllowedForAdmin,
  parseCidrList,
  type ParsedCidr,
} from '../../core/http/cidr-matcher.js';

/**
 * Конфигурация временного «Режима администратора» и серверного надзора (#2018).
 * Читается исключительно из переменных окружения (`ADMIN_ALLOWED_CIDRS`,
 * `ADMIN_SUPERVISION_EMAILS`) — недоступна для изменения через UI портала.
 */
@Injectable()
export class AdminModeConfig implements OnModuleInit {
  private readonly allowedCidrs: readonly ParsedCidr[];
  private readonly supervisionEmails: ReadonlySet<string>;
  private readonly isProduction: boolean;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(AdminModeConfig.name);
    this.isProduction = process.env.NODE_ENV === 'production';

    const parsed = parseCidrList(process.env.ADMIN_ALLOWED_CIDRS);
    if (!parsed.ok) {
      throw new Error(`Некорректный IP/CIDR в ADMIN_ALLOWED_CIDRS: "${parsed.invalid}"`);
    }
    this.allowedCidrs = parsed.cidrs;
    this.supervisionEmails = parseSupervisionEmails(process.env.ADMIN_SUPERVISION_EMAILS);
  }

  /** В `production` предупреждает при старте, если `ADMIN_ALLOWED_CIDRS` не задан (fail-closed). */
  onModuleInit(): void {
    if (this.isProduction && this.allowedCidrs.length === 0) {
      this.logger.warn(
        'ADMIN_ALLOWED_CIDRS пуст в production: включение режима администратора заблокировано (fail-closed) до настройки подсетей офиса/VPN',
      );
    }
  }

  /**
   * Проверяет, входит ли IP-адрес клиента в `ADMIN_ALLOWED_CIDRS`.
   * В `production` пустой список работает строго fail-closed (`false`), чтобы без
   * явной настройки офисных/VPN подсетей режим администратора нельзя было включить из интернета.
   * В `dev`/`test` пустой список разрешает локальную работу и автотесты.
   */
  isIpAllowed(ip: string | undefined | null): boolean {
    if (this.isProduction && this.allowedCidrs.length === 0) return false;
    return isIpAllowedForAdmin(ip, this.allowedCidrs);
  }

  /** Проверяет, выдан ли сотруднику серверный надзор (`ADMIN_SUPERVISION_EMAILS`). */
  isSupervisionEmail(email: string | undefined | null): boolean {
    if (!email) return false;
    return this.supervisionEmails.has(email.trim().toLowerCase());
  }
}
