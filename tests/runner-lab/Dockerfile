FROM node:26.13.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends nftables iproute2 util-linux \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/lab
COPY tests/runner-lab/ ./
