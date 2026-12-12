import { VaultGalleryRepository } from './vault-gallery.repository.js';
import { VaultGalleryService } from './vault-gallery.service.js';
import { VaultRepository } from './vault.repository.js';
import { VaultWriteRepository } from './vault-write.repository.js';
import { VaultService } from './vault.service.js';

/** Провайдеры витрины беседы (#211) и сквозной медиа-галереи (#1465) для ChatModule. */
export const VAULT_PROVIDERS = [
  VaultRepository,
  VaultGalleryRepository,
  VaultGalleryService,
  VaultWriteRepository,
  VaultService,
];

export { VaultController } from './vault.controller.js';
