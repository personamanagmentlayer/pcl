FROM python:3.11-slim

WORKDIR /app
COPY . .
RUN pip install -r requirements.txt
ENV DB_PASSWORD="pr0dBilling2024!"
CMD ["python", "-m", "billing"]
