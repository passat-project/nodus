import { FileText, Image as ImageIcon, Link2, Music, Video } from 'lucide-react';
import { ui } from '@nodus/contracts';

/** Категории агрегированной витрины вложений проекта (#1510). */
export const PROJECT_VAULT_CATEGORIES = [
  ['image', ui.chat.vaultImages, ImageIcon],
  ['video', ui.chat.vaultVideos, Video],
  ['audio', ui.chat.vaultAudios, Music],
  ['document', ui.chat.vaultFiles, FileText],
  ['link', ui.chat.vaultLinks, Link2],
] as const;
