import { Module, forwardRef } from '@nestjs/common';

import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { EmployeeFieldValuesProvider } from './ports/employee-field-values.provider.js';
import { EMPLOYEE_FIELD_VALUES_READER } from './ports/employee-field-values.port.js';
import { EmployeeFormulaValuesProvider } from './ports/employee-formula-values.provider.js';
import { EMPLOYEE_FORMULA_VALUES } from './ports/employee-formula-values.port.js';
import { UsersRepository } from './users.repository.js';

/**
 * Порты directory для чужих модулей (ADR-0012): счётчик значений атрибутов
 * сотрудников (#814) и пакетный read-порт профилей сотрудников для формул (#1808).
 * Тонкий модуль без HTTP и доменных сервисов: table `users` остаётся
 * приватной для directory (I3).
 */
@Module({
  imports: [forwardRef(() => ProjectsPortsModule)],
  providers: [
    UsersRepository,
    EmployeeFieldValuesProvider,
    { provide: EMPLOYEE_FIELD_VALUES_READER, useExisting: EmployeeFieldValuesProvider },
    EmployeeFormulaValuesProvider,
    { provide: EMPLOYEE_FORMULA_VALUES, useExisting: EmployeeFormulaValuesProvider },
  ],
  exports: [EMPLOYEE_FIELD_VALUES_READER, EMPLOYEE_FORMULA_VALUES],
})
export class DirectoryPortsModule {}
