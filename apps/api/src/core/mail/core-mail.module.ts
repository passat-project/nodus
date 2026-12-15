import { Global, Module } from '@nestjs/common';

import { SYSTEM_MAILER } from '../ports/system-mailer.port.js';
import { CORE_MAIL_CONFIG, CoreMailConfig } from './core-mail.config.js';
import { SmtpClientFactory } from './smtp-client.factory.js';
import { SystemMailerService } from './system-mailer.service.js';

/**
 * Глобальный почтовый модуль ядра (`core/mail`, #991, I3/I6/I13):
 * предоставляет общую фабрику SMTP-клиентов (`SmtpClientFactory`) для обоих
 * независимых профилей (`correspondence` и `system`) и порт `SYSTEM_MAILER`
 * для системных рассылок (`directory`, `auth` и будущих потребителей).
 */
@Global()
@Module({
  providers: [
    {
      provide: CORE_MAIL_CONFIG,
      useFactory: () => new CoreMailConfig(),
    },
    SmtpClientFactory,
    SystemMailerService,
    {
      provide: SYSTEM_MAILER,
      useExisting: SystemMailerService,
    },
  ],
  exports: [CORE_MAIL_CONFIG, SmtpClientFactory, SYSTEM_MAILER],
})
export class CoreMailModule {}
