FROM public.ecr.aws/lambda/python:3.11

# Lean CPU-only ONNX Runtime container image — NO PyTorch, CUDA, BasicSR, or FaceXLib bloat!
# Model weights are cached at runtime from S3 models/ prefix into /tmp (512 MB free tier).
ENV OMP_NUM_THREADS=2 \
    OPENBLAS_NUM_THREADS=2 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements.txt ${LAMBDA_TASK_ROOT}/
RUN pip install --no-cache-dir -r ${LAMBDA_TASK_ROOT}/requirements.txt

COPY bg_remover.py photo_enhancer.py handler.py ${LAMBDA_TASK_ROOT}/

CMD ["handler.lambda_handler"]
