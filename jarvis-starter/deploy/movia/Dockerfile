# Build during operator provisioning. Staging never pulls or installs packages.
FROM node:22-alpine
RUN apk add --no-cache python3 tzdata git && \
    python3 -I -c 'from zoneinfo import ZoneInfo; ZoneInfo("Europe/Copenhagen")'
ENV PYTHONDONTWRITEBYTECODE=1
USER 65534:65534
