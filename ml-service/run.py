"""Start the ML service:  python ml-service/run.py   (or from inside ml-service:  python run.py)"""
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parent))

from src import config  # noqa: E402

if __name__ == "__main__":
    uvicorn.run("src.main:app", host="0.0.0.0", port=config.ML_SERVICE_PORT, reload=False, log_level="info")
