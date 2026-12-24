# syntax=docker/dockerfile:1.18
FROM public.ecr.aws/lambda/python:3.12@sha256:9935ca3dbb043ffd9655914870cb24ee6700649cb69782761c630a5c4d490eb6
RUN dnf -y --releasever=latest upgrade && dnf clean all
ENV TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=1
COPY requirements.txt /tmp/
RUN python -m pip install --disable-pip-version-check --no-cache-dir --require-hashes --only-binary=:all: --target /var/task -r /tmp/requirements.txt
ADD --checksum=sha256:ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665 --chmod=0444 https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx/model.onnx /opt/e5/model.onnx
ADD --checksum=sha256:0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39 --chmod=0444 https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/tokenizer.json /opt/e5/tokenizer.json
COPY encoder.py test_encoder.py /var/task/
CMD ["encoder.handler"]
