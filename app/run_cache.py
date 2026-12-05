"""Server-side completed-run cache supporting local dev_cache/ and Google Cloud Storage."""

from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("paper_playground.run_cache")


def _clean_segment(raw: str, strip_arxiv_prefix: bool = False) -> str:
    text = (raw or "").strip()
    if strip_arxiv_prefix and text.lower().startswith("arxiv-"):
        text = text[6:]
    text = re.sub(r"[^a-zA-Z0-9._-]+", "_", text).strip("_")
    return text or "unknown"


class RunCache:
    """Persists completed runs under {paper_id}/{model}/{prompt_version}.json (never stores PDFs)."""

    def __init__(self, local_dir: Path) -> None:
        self.local_dir = local_dir
        self._gcs_client = None

    def backend_name(self) -> str:
        backend = os.getenv("CACHE_BACKEND", "local").strip().lower()
        bucket = os.getenv("RUN_CACHE_BUCKET", "").strip()
        if backend == "gcs" and bucket:
            return "gcs"
        return "local"

    def make_key(self, paper_key: str, model: str, prompt_version: str) -> str:
        pid = _clean_segment(paper_key, strip_arxiv_prefix=True)
        mdl = _clean_segment(model)
        ver = _clean_segment(prompt_version)
        return f"{pid}/{mdl}/{ver}.json"

    def _get_gcs_bucket(self):
        from google.cloud import storage

        if self._gcs_client is None:
            self._gcs_client = storage.Client()
        bucket_name = os.getenv("RUN_CACHE_BUCKET", "").strip()
        return self._gcs_client.bucket(bucket_name)

    def get_run(self, paper_key: str, model: str, prompt_version: str) -> Optional[dict[str, Any]]:
        key = self.make_key(paper_key, model, prompt_version)
        backend = self.backend_name()

        if backend == "gcs":
            try:
                blob = self._get_gcs_bucket().blob(key)
                if not blob.exists():
                    return None
                data = json.loads(blob.download_as_text(encoding="utf-8"))
                logger.info("GCS run cache HIT: %s", key)
                return data
            except Exception as exc:
                logger.warning("GCS run cache read error (%s): %s", key, exc)
                return None

        path = self.local_dir / key
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            logger.info("Local run cache HIT: %s", path)
            return data
        except Exception as exc:
            logger.warning("Local run cache read error (%s): %s", path, exc)
            return None

    def save_run(self, paper_key: str, model: str, prompt_version: str, payload: dict[str, Any]) -> str:
        key = self.make_key(paper_key, model, prompt_version)
        backend = self.backend_name()
        serialized = json.dumps(payload, indent=2)

        if backend == "gcs":
            blob = self._get_gcs_bucket().blob(key)
            blob.upload_from_string(serialized, content_type="application/json")
            logger.info("GCS run cache SAVED: gs://%s/%s", os.getenv("RUN_CACHE_BUCKET", ""), key)
            return key

        path = self.local_dir / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(serialized, encoding="utf-8")
        logger.info("Local run cache SAVED: %s", path)
        return key

    def spend_key_today(self) -> str:
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        return f"meta/spend-{day}.json"

    def get_daily_spend(self) -> float:
        key = self.spend_key_today()
        if self.backend_name() == "gcs":
            try:
                blob = self._get_gcs_bucket().blob(key)
                if not blob.exists():
                    return 0.0
                data = json.loads(blob.download_as_text(encoding="utf-8"))
                return float(data.get("total_usd", 0.0))
            except Exception as exc:
                logger.warning("GCS daily spend read error (%s): %s", key, exc)
                return 0.0

        path = self.local_dir / key
        if not path.is_file():
            return 0.0
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return float(data.get("total_usd", 0.0))
        except Exception as exc:
            logger.warning("Local daily spend read error (%s): %s", path, exc)
            return 0.0

    def add_daily_spend(self, delta_usd: float, stage: str, model: str) -> float:
        key = self.spend_key_today()
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        current = {"date": day, "total_usd": 0.0, "calls": 0}

        if self.backend_name() == "gcs":
            try:
                blob = self._get_gcs_bucket().blob(key)
                if blob.exists():
                    current = json.loads(blob.download_as_text(encoding="utf-8"))
                current["total_usd"] = round(float(current.get("total_usd", 0.0)) + max(0.0, float(delta_usd)), 6)
                current["calls"] = int(current.get("calls", 0)) + 1
                current["last_stage"] = stage
                current["last_model"] = model
                current["updated_at"] = datetime.now(timezone.utc).isoformat()
                blob.upload_from_string(json.dumps(current, indent=2), content_type="application/json")
                return float(current["total_usd"])
            except Exception as exc:
                logger.warning("GCS daily spend write error (%s): %s", key, exc)
                return float(current.get("total_usd", 0.0))

        path = self.local_dir / key
        try:
            if path.is_file():
                current = json.loads(path.read_text(encoding="utf-8"))
            current["total_usd"] = round(float(current.get("total_usd", 0.0)) + max(0.0, float(delta_usd)), 6)
            current["calls"] = int(current.get("calls", 0)) + 1
            current["last_stage"] = stage
            current["last_model"] = model
            current["updated_at"] = datetime.now(timezone.utc).isoformat()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(current, indent=2), encoding="utf-8")
            return float(current["total_usd"])
        except Exception as exc:
            logger.warning("Local daily spend write error (%s): %s", path, exc)
            return float(current.get("total_usd", 0.0))
