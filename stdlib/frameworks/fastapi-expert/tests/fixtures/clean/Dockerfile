# CLEAN FIXTURE
FROM python:3.13-slim
WORKDIR /srv
COPY . .
CMD ["fastapi", "run", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "10.0.0.0/8"]
