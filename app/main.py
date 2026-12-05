"""FastAPI entrypoint for Paper-to-Playground (M0 scaffold)."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

load_dotenv()

MODEL_SPEC = os.getenv("MODEL_SPEC", "gemini-4-neon")
MODEL_CODE = os.getenv("MODEL_CODE", "gemini-4-neon")
MODEL_FAST = os.getenv("MODEL_FAST", "gemini-4-hydrogen")

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
DEMO_CACHE_DIR = BASE_DIR / "demo_cache"

app = FastAPI(title="Paper-to-Playground", version="0.1.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index() -> FileResponse:
    """Serve the single-page frontend."""
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
async def health() -> dict:
    """Health check and runtime configuration summary."""
    return {
        "status": "ok",
        "service": "paper-to-playground",
        "milestone": "M0",
        "gemini_key_configured": bool(os.getenv("GEMINI_API_KEY")),
        "models": {
            "spec": os.getenv("MODEL_SPEC", MODEL_SPEC),
            "code": os.getenv("MODEL_CODE", MODEL_CODE),
            "fast": os.getenv("MODEL_FAST", MODEL_FAST),
        },
    }
