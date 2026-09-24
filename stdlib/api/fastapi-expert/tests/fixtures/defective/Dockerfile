# DEFECTIVE FIXTURE
FROM python:3.12-slim
WORKDIR /srv
COPY . .
RUN pip install -r requirements.txt
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--reload", "--forwarded-allow-ips", "*"]
