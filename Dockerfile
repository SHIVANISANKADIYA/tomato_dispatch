FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends redis-server && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
COPY start.sh .
ENV DB_PATH=/srv/data/tomato.db
RUN mkdir -p data
CMD ["sh", "start.sh"]
