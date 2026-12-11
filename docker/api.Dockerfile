# syntax=docker/dockerfile:1.18
ARG RUST_BUILDER=rust:1.97-slim-bookworm@sha256:2775a09d208ff0d7c1f50490c45b62db929e87ba1dcbc3f2132ac71a704bcdd3
ARG TESSERIX_RUNTIME=debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

FROM ${RUST_BUILDER} AS build
# ONNX Runtime's prebuilt library links against libstdc++.
RUN apt-get update \
    && apt-get install --no-install-recommends -y pkg-config libssl-dev libstdc++-12-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY services/api ./services/api
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    touch services/api/src/*.rs \
    && cargo build --locked --release -p roamie-api --bin roamie-api \
    && mkdir -p /out \
    && cp target/release/roamie-api /out/roamie-api

FROM ${TESSERIX_RUNTIME}
# Memory videos need ffmpeg and DejaVu Sans; the static ONNX Runtime needs libstdc++.
USER root
# Bump to pull new Debian security updates; the build cache otherwise reuses the upgrade layer.
ARG SECURITY_UPDATES=2026-12-12
RUN echo "security updates ${SECURITY_UPDATES}" && apt-get update \
    && apt-get upgrade -y \
    && apt-get install --no-install-recommends -y ca-certificates tini ffmpeg fonts-dejavu-core libstdc++6 libbrotli1 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/*
USER 10001:10001
COPY --from=build --chown=10001:10001 /out/ /app/
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/app/roamie-api"]
