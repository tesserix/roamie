# syntax=docker/dockerfile:1.18
ARG ROAMIE_API_IMAGE
FROM public.ecr.aws/awsguru/aws-lambda-adapter@sha256:46d6625e68cbbdd2efab4a20245977664513f13ffef47915b000d431adcea0b4 AS adapter
FROM ${ROAMIE_API_IMAGE} AS aws
USER root
RUN apt-get update \
    && apt-get install --no-install-recommends -y python3 python3-venv postgresql-client \
    && python3 -m venv /opt/roamie-bootstrap \
    && rm -rf /var/lib/apt/lists/*
COPY infra/aws/bootstrap/requirements.txt /tmp/requirements.txt
RUN /opt/roamie-bootstrap/bin/pip install --no-cache-dir --require-hashes -r /tmp/requirements.txt \
    && rm /tmp/requirements.txt
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
COPY --chown=10001:10001 infra/aws/bootstrap/src/roamie_aws_bootstrap /app/roamie_aws_bootstrap
COPY docker/certs/rds-ap-south-1-bundle.pem /app/rds-ca.pem
USER 10001:10001
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1
ENV AWS_LWA_PORT=8080 AWS_LWA_READINESS_CHECK_PATH=/healthz AWS_LWA_ASYNC_INIT=true
ENTRYPOINT ["/opt/roamie-bootstrap/bin/python", "-m", "roamie_aws_bootstrap"]

FROM aws AS smoke
ENTRYPOINT ["/app/roamie-api"]

FROM aws AS runtime
