# `infra/ocr` — Локальный сервис распознавания текста (OCR, #1246)

Минималистичный self-hosted микросервис распознавания сканов, фотографий и PDF на базе **RapidOCR v3 (`PP-OCRv5` ONNX)** + **RapidOrientation** + **pypdfium2** + **pillow-heif** (I11 zero cloud).

## Особенности

- **100% офлайн-старт:** все веса (`ch_PP-OCRv5_det_server`, `ch_PP-OCRv5_det_mobile`, `cyrillic_PP-OCRv5_rec_mobile`, `eslav_PP-OCRv5_rec_mobile`, `PP-LCNet_x1_0_doc_ori`) предзагружаются на этапе `docker build`. В проде контейнер работает в изолированной сети `nodus_internal` без доступа в интернет.
- **Точность на документах и чертежах:** по умолчанию используется `det_server` (`limit_side_len=2048`) + `cyrillic_PP-OCRv5_rec_mobile` (русский + белорусский `і`/`ў` + английские шифры) с выключенным китайским `line_cls` и умным автоповоротом страниц `0°/90°/180°/270°` (с защитой от ложных переворотов на крупноформатных чертежах A2/A1).
- **Форматы:** PDF (потоковый рендер только запрошенных страниц), JPG, PNG, WEBP, BMP, многостраничный TIFF, HEIC/HEIF.

## Эндпоинты

- `GET /health` — статус готовности моделей (`200 OK`), без авторизации (для Docker healthcheck в `nodus_internal`).
- `POST /v1/ocr/image` — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`, опционально `prefilter=true` и `text_presence_only=true` для быстрого `det`-only отсева картинок без текста на 640px, #1250).
- `POST /v1/ocr/pdf-pages` — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`, `pages="1,2"`, опционально `dpi`).

## Переменные окружения

| Переменная           | По умолчанию | Назначение                                                  |
| -------------------- | ------------ | ----------------------------------------------------------- |
| `AUTH_TOKEN`         | _(пусто)_    | Секретный Bearer-токен (совпадает с `OCR_AUTH_TOKEN` в API) |
| `OCR_DET_MODEL`      | `server`     | Детектор текста: `server` (точнее) или `mobile` (быстрее)   |
| `OCR_REC_LANG`       | `cyrillic`   | Распознаватель: `cyrillic` (лучше на рус/бел) или `eslav`   |
| `OCR_PDF_DPI`        | `220`        | DPI рендера PDF-страниц (`100..400`)                        |
| `OCR_LIMIT_SIDE_LEN` | `2048`       | Максимальная сторона входного изображения для детектора     |
| `OCR_OMP_THREADS`    | `4`          | Лимит потоков CPU ONNX Runtime                              |
| `OCR_DEVICE`         | `cpu`        | Режим выполнения: `cpu` (`0 ГБ VRAM`) или `cuda`            |
