# Локальный OCR-микросервис Nodus (#1246, RapidOCR PP-OCRv5 ONNX, I11 zero cloud).
# Веса моделей предзагружаются при сборке образа — в проде контейнер запускается
# в полностью изолированной сети `nodus_internal` без доступа в интернет.
FROM python:3.12-slim

ARG OCR_RUNTIME=cpu
ARG OCR_DET_MODEL=server
ARG OCR_REC_LANG=cyrillic

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    OMP_WAIT_POLICY=PASSIVE \
    OCR_DET_MODEL=${OCR_DET_MODEL} \
    OCR_REC_LANG=${OCR_REC_LANG} \
    HOST=0.0.0.0 \
    PORT=9008

# Минимальные системные библиотеки для OpenCV headless, ONNX Runtime и HEIF.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libglib2.0-0 \
      libgl1 \
      libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --upgrade pip \
    && if [ "$OCR_RUNTIME" = "cuda" ]; then \
         pip install "onnxruntime-gpu==1.32.0"; \
       else \
         pip install "onnxruntime==1.32.0"; \
       fi \
    && pip install -r /app/requirements.txt

COPY config.py tiling.py engine.py http_helpers.py app.py run.py /app/

# Предзагружаем все ONNX-веса (det server + mobile, rec cyrillic + eslav, doc_ori),
# чтобы переключение OCR_DET_MODEL / OCR_REC_LANG через env работало 100% офлайн.
RUN OCR_DET_MODEL=server OCR_REC_LANG=cyrillic python -c "from engine import preload_models; preload_models()" \
    && OCR_DET_MODEL=mobile OCR_REC_LANG=eslav python -c "from engine import preload_models; preload_models()"

# Запуск от непривилегированного пользователя (security best practice).
RUN useradd --create-home --shell /usr/sbin/nologin nodus \
    && chown -R nodus:nodus /app /usr/local/lib/python3.12/site-packages/rapidocr /usr/local/lib/python3.12/site-packages/rapid_orientation

USER nodus

EXPOSE 9008

# Запуск через Python-entrypoint (#1499): валидирует OCR_WORKERS (1..4) и держит PID 1 без shell.
CMD ["python", "run.py"]
