FROM python:3.11-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
COPY ml-service/requirements.txt .
RUN pip install -r requirements.txt
COPY ml-service/ .
# trained models are written here; mounted as a volume so they survive container restarts
VOLUME ["/app/models"]
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8000/health', timeout=3).status==200 else 1)"
CMD ["python", "run.py"]
