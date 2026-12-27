# The release build environment. Every input is pinned: the base image by
# digest, squashfs-tools by exact Debian version (apt fails rather than
# silently picking a different one).
FROM node:22.23.0-bookworm@sha256:e0d149b4727ac0c20d9774e801e423d7a946a0bffced886f42cfe9cd3c67820a
RUN apt-get update \
 && apt-get install -y --no-install-recommends squashfs-tools=1:4.5.1-1 \
 && rm -rf /var/lib/apt/lists/*
