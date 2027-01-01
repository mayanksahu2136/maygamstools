FROM public.ecr.aws/lambda/python:3.11

ENV OMP_NUM_THREADS=2 \
    OPENBLAS_NUM_THREADS=2 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY backend/requirements-ai.txt ${LAMBDA_TASK_ROOT}/
RUN pip install --no-cache-dir -r ${LAMBDA_TASK_ROOT}/requirements-ai.txt

COPY backend/ai/session_manager.py ${LAMBDA_TASK_ROOT}/session_manager.py
COPY backend/ai/background_remover/engine.py ${LAMBDA_TASK_ROOT}/bg_remover.py
COPY backend/ai/photo_enhancer/engine.py ${LAMBDA_TASK_ROOT}/photo_enhancer.py
COPY backend/ai_worker.py ${LAMBDA_TASK_ROOT}/ai_worker.py

CMD ["ai_worker.lambda_handler"]
