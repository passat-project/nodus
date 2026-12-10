import { Module } from '@nestjs/common';

import { AbsencesRepository } from './absences.repository.js';
import { ABSENCES_READER } from './ports/absences-reader.port.js';
import { AbsencesReaderProvider } from './ports/absences-reader.provider.js';

/**
 * Тонкий экспортный модуль портов «Отсутствий» (ADR-0012, I3):
 * экспортирует только read-порт `ABSENCES_READER` без доменных контроллеров
 * и сервисов мутации.
 */
@Module({
  providers: [
    AbsencesRepository,
    AbsencesReaderProvider,
    { provide: ABSENCES_READER, useExisting: AbsencesReaderProvider },
  ],
  exports: [ABSENCES_READER],
})
export class AbsencesPortsModule {}
