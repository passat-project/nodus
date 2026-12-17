import { Inject, Injectable } from '@nestjs/common';
import type {
  AuthUser,
  OfficeMode,
  OfficeSession,
  OfficeTheme,
  OfficeUiTheme,
  OfficeVersionList,
} from '@nodus/contracts';
import { ErrorCode, fileExtension, isOfficeTextFormat, officeFormat } from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { FileObjectRow } from '../files.repository.js';
import { FilesRepository } from '../files.repository.js';
import { OFFICE_CONFIG, type OfficeConfig } from './office.config.js';
import { OfficeSessionsStore } from './office-sessions.store.js';
import { OfficeTokenService } from './office-token.service.js';

/**
 * Сессия документа ONLYOFFICE (#138): право контекста (I8) → конфиг для
 * DocsAPI.DocEditor, собранный ЦЕЛИКОМ на сервере и подписанный JWT.
 * Право = владение файлом ИЛИ решение контрибьютора контекста (chat —
 * участник беседы с вложением, letter — видимое письмо; реестр
 * `FileAccessRegistry`, I13).
 */
@Injectable()
export class OfficeSessionService {
  constructor(
    private readonly repository: FilesRepository,
    @Inject(OFFICE_CONFIG) private readonly config: OfficeConfig,
    private readonly tokens: OfficeTokenService,
    private readonly signedUrls: SignedUrlService,
    private readonly fileAccess: FileAccessRegistry,
    private readonly sessions: OfficeSessionsStore,
  ) {}

  /** Общий резолвер прав (сессия и список версий): NOT_FOUND прячет чужие
   *  файлы (не раскрываем существование, как у бесед чата). `textDenied` —
   *  вето на чтение текста ИИ (конфиденциальное письмо, #922). */
  async resolveAccess(
    fileId: string,
    userId: string,
  ): Promise<{ file: FileObjectRow; canEdit: boolean; textDenied: boolean }> {
    const file = await this.repository.findById(fileId);
    if (!file) throw DomainException.notFound('File not found');
    const isOwner = file.ownerId === userId;
    let contextCanView = false;
    let contextCanEdit = false;
    let immutable = false;
    let denied = false;
    let textDenied = false;
    for (const contributor of this.fileAccess.contributors()) {
      const decision = await contributor.check(fileId, userId);
      if (decision) {
        contextCanView ||= decision.canView;
        contextCanEdit ||= decision.canEdit;
        // Неизменяемость контекста — вето поверх владения (#55): файл письма
        // не правит даже тот, кто его загрузил.
        immutable ||= decision.immutable === true;
        // Явный отказ контекста — вето на просмотр поверх ВЛАДЕНИЯ (#461,
        // AUD-004): владение файлом не обходит круг участников. Положительное
        // решение другого контекста остаётся в силе — решающий задачи (#433)
        // читает вложение из беседы задачи, не состоя в ней.
        denied ||= decision.deny === true;
        // Чтение текста ИИ — отдельное вето контекста (#922): конфиденциальное
        // вложение не читается даже тем, кому письмо видно.
        textDenied ||= decision.textDenied === true;
      }
    }
    const canView = contextCanView || (isOwner && !denied);
    const canEdit = (contextCanEdit || (isOwner && !denied)) && !immutable;
    if (!canView) throw DomainException.notFound('File not found');
    return { file, canEdit, textDenied };
  }

  /** Список версий (сохранения DS), новые сверху; права те же, что у сессии. */
  async listVersions(fileId: string, userId: string): Promise<OfficeVersionList> {
    const { file } = await this.resolveAccess(fileId, userId);
    const rows = await this.repository.findVersions(file.id);
    return {
      items: rows.map((row) => ({
        version: row.version,
        size: row.size,
        mime: row.mime,
        createdAt: row.createdAt.toISOString(),
        url: this.signedUrls.fileVersionUrl(file.id, row.version),
      })),
    };
  }

  async createSession(
    fileId: string,
    user: AuthUser,
    mode: OfficeMode,
    requestedVersion?: number,
    theme?: OfficeTheme,
  ): Promise<OfficeSession> {
    if (!this.config.enabled) {
      throw new DomainException(
        ErrorCode.FILE_OFFICE_DISABLED,
        'Office viewer is disabled',
        undefined,
        503,
      );
    }
    const { file, canEdit } = await this.resolveAccess(fileId, user.id);
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    const format = officeFormat(file.name);
    if (!format) {
      throw new DomainException(
        ErrorCode.FILE_OFFICE_UNSUPPORTED,
        'Format is not supported by office viewer',
        { extension: fileExtension(file.name) },
      );
    }

    // Просмотр архивной версии прямо в ONLYOFFICE (#495): строго только чтение
    // (canEdit=false), чтобы прошлую версию нельзя было случайно перезаписать.
    let targetVersion = file.version;
    let targetSize = file.size;
    let targetMime = file.mime;
    let isHistorical = false;
    if (requestedVersion !== undefined && requestedVersion !== file.version) {
      const versionRow = await this.repository.findVersion(file.id, requestedVersion);
      if (!versionRow) {
        throw DomainException.notFound('File version not found');
      }
      targetVersion = versionRow.version;
      targetSize = versionRow.size;
      targetMime = versionRow.mime;
      isHistorical = true;
    }

    if (targetSize > this.config.maxViewBytes) {
      throw new DomainException(
        ErrorCode.FILE_OFFICE_TOO_LARGE,
        'File exceeds office viewer size limit',
        { maxBytes: this.config.maxViewBytes, size: targetSize },
        413,
      );
    }

    const canEditFinal = !isHistorical && this.config.editEnabled && format.editable && canEdit;
    const effectiveMode: OfficeMode = mode === 'edit' && canEditFinal ? 'edit' : 'view';

    const document = {
      fileType: fileExtension(file.name),
      // Ключ ко-эдитинга: одна актуальная версия файла = одна сессия DS для всех
      // зрителей; с сохранением новой версии ключ меняется (кэш DS не смешивает
      // версии). Для просмотра архивной версии (`isHistorical`) добавляем суффикс
      // `.ro`, чтобы кэш недавней edit-сессии той же версии в DS не подмешивал
      // несохранённый/свежий буфер поверх неизменяемого снимка (#495).
      // Алфавит ключа DS — 0-9-.a-zA-Z_= (двоеточие запрещено — репро #138).
      key: isHistorical ? `${file.id}.v${targetVersion}.ro` : `${file.id}.v${targetVersion}`,
      title: file.name,
      // Абсолютный внутренний URL: документ скачивает КОНТЕЙНЕР DS, не браузер.
      // Текстовые форматы — c office=1: контент-эндпоинт отдаст UTF-8+BOM,
      // иначе DS повисает на невидимом диалоге выбора кодировки (29.09).
      // Флаг входит в подпись ссылки (#1007): к обычной ссылке его не добавить.
      // SEC-03 / SEC-07: закрепляем конкретную версию `?v=` и короткий TTL (30 мин),
      // чтобы конфиг сессии не открывал будущие версии и не жил сутки после отзыва.
      url: `${this.config.apiInternalUrl}${this.signedUrls.fileContentUrl(file.id, {
        office: isOfficeTextFormat(file.name),
        version: targetVersion,
        ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
      })}`,
      permissions: { edit: effectiveMode === 'edit', download: true, print: true },
    };
    // Согласование темы интерфейса ONLYOFFICE Docs 9.x с темой Nodus:
    // theme-white / theme-night оставляют сам лист документа белым по умолчанию,
    // а при желании пользователь может включить «Тёмный документ» на вкладке «Вид».
    const uiTheme: OfficeUiTheme | undefined =
      theme === 'dark' ? 'theme-night' : theme === 'light' ? 'theme-white' : undefined;
    const editorConfig = {
      mode: effectiveMode,
      lang: 'ru',
      callbackUrl: `${this.config.apiInternalUrl}/api/v1/files/${file.id}/office-callback`,
      user: { id: user.id, name: user.displayName },
      customization: {
        forcesave: effectiveMode === 'edit',
        compactHeader: true,
        // «О продукте» — ссылка на разработчика (ONLYOFFICE); реклама
        // (feedback, маркетплейс плагинов, AI-кнопки) — выключена (29.09).
        about: true,
        feedback: false,
        plugins: false,
        ...(uiTheme ? { uiTheme } : {}),
      },
    };
    const token = await this.tokens.sign({ document, editorConfig });
    // Реестр для drop при деактивации (#356): только правка — просмотр
    // сохранять не может, держать его ключи незачем.
    if (effectiveMode === 'edit') {
      await this.sessions.register(user.id, document.key);
    }

    return {
      fileId: file.id,
      name: file.name,
      mime: targetMime,
      size: targetSize,
      version: targetVersion,
      mode: effectiveMode,
      canEdit: canEditFinal,
      documentType: format.documentType,
      document,
      editorConfig,
      token,
    };
  }
}
