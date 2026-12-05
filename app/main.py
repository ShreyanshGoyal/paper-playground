"""FastAPI entrypoint for Paper-to-Playground."""

from __future__ import annotations

import hashlib
import logging
import os
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.gemini_client import extract_spec_from_pdf, generate_sim_code
from app.paper import fetch_arxiv_pdf, validate_uploaded_pdf
from app.schemas import CodeRequest, CodeResponse, GeminiCallMeta, SpecResponse, TraceInfo

load_dotenv()
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("paper_playground.api")

MODEL_SPEC = os.getenv("MODEL_SPEC", "gemini-4-neon")
MODEL_CODE = os.getenv("MODEL_CODE", "gemini-4-neon")
MODEL_FAST = os.getenv("MODEL_FAST", "gemini-4-hydrogen")

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
DEMO_CACHE_DIR = BASE_DIR / "demo_cache"

# In-memory cache (stateless-safe across a warm Cloud Run instance; never relies on local disk writes)
SPEC_CACHE: dict[str, dict[str, Any]] = {}
CODE_CACHE: dict[str, dict[str, Any]] = {}

app = FastAPI(title="Paper-to-Playground", version="0.3.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index() -> FileResponse:
    """Serve the single-page frontend."""
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
async def health() -> dict[str, Any]:
    """Health check and runtime configuration summary."""
    return {
        "status": "ok",
        "service": "paper-to-playground",
        "milestone": "M2",
        "gemini_key_configured": bool(os.getenv("GEMINI_API_KEY")),
        "models": {
            "spec": os.getenv("MODEL_SPEC", MODEL_SPEC),
            "code": os.getenv("MODEL_CODE", MODEL_CODE),
            "fast": os.getenv("MODEL_FAST", MODEL_FAST),
        },
    }


@app.post("/api/spec", response_model=SpecResponse)
async def create_spec(request: Request) -> SpecResponse:
    """Extract a structured simulation specification from an arXiv URL or uploaded PDF."""
    content_type = request.headers.get("content-type", "").lower()
    arxiv_url = ""
    bypass_cache = False
    uploaded_file: UploadFile | None = None

    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_url = form.get("arxiv_url")
        if isinstance(raw_url, str):
            arxiv_url = raw_url.strip()
        raw_bypass = form.get("bypass_cache")
        if isinstance(raw_bypass, str):
            bypass_cache = raw_bypass.lower() in ("1", "true", "yes")
        file_obj = form.get("file")
        if file_obj is not None and hasattr(file_obj, "read"):
            uploaded_file = file_obj  # type: ignore[assignment]
    else:
        try:
            body = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid request body: {exc}") from exc
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
        arxiv_url = str(body.get("arxiv_url") or "").strip()
        bypass_cache = bool(body.get("bypass_cache", False))

    if not arxiv_url and uploaded_file is None:
        raise HTTPException(
            status_code=400,
            detail="Provide either 'arxiv_url' or an uploaded PDF 'file'.",
        )

    try:
        if uploaded_file is not None:
            pdf_bytes = await uploaded_file.read()
            pdf_bytes, paper_key, source_label = validate_uploaded_pdf(
                pdf_bytes, getattr(uploaded_file, "filename", None)
            )
        else:
            pdf_bytes, paper_key, source_label = await fetch_arxiv_pdf(arxiv_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to download PDF from arXiv: {exc}",
        ) from exc

    if not bypass_cache and paper_key in SPEC_CACHE:
        cached_entry = SPEC_CACHE[paper_key]
        logger.info("Serving SPEC_CACHE hit for %s", paper_key)
        return SpecResponse(
            spec=cached_entry["spec"],
            paper_key=paper_key,
            cached=True,
            model=cached_entry["model"],
            purpose=f"{cached_entry['purpose']} (memory cache)",
            ms=0,
            gemini=GeminiCallMeta(
                model=cached_entry["model"],
                purpose=f"{cached_entry['purpose']} (memory cache)",
                ms=0,
                fallback_from=cached_entry.get("fallback_from"),
            ),
            trace=TraceInfo(
                stage=cached_entry.get("stage", "extract_spec"),
                model=cached_entry["model"],
                fell_back=bool(cached_entry.get("fell_back", False)),
                ms=0,
                fallback_from=cached_entry.get("fallback_from"),
            ),
        )

    logger.info("Extracting spec for %s (%s, %d bytes)", paper_key, source_label, len(pdf_bytes))
    try:
        spec, meta = await run_in_threadpool(extract_spec_from_pdf, pdf_bytes)
    except Exception as exc:
        logger.exception("Gemini spec extraction failed for %s", paper_key)
        raise HTTPException(
            status_code=500,
            detail=f"Gemini spec extraction failed: {exc}",
        ) from exc

    SPEC_CACHE[paper_key] = {
        "spec": spec,
        "stage": meta["stage"],
        "model": meta["model"],
        "fell_back": meta["fell_back"],
        "purpose": meta["purpose"],
        "fallback_from": meta.get("fallback_from"),
    }

    return SpecResponse(
        spec=spec,
        paper_key=paper_key,
        cached=False,
        model=meta["model"],
        purpose=meta["purpose"],
        ms=meta["ms"],
        gemini=GeminiCallMeta(
            model=meta["model"],
            purpose=meta["purpose"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
        trace=TraceInfo(
            stage=meta["stage"],
            model=meta["model"],
            fell_back=meta["fell_back"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
    )


@app.post("/api/code", response_model=CodeResponse)
async def create_code(req: CodeRequest) -> CodeResponse:
    """Generate self-contained Canvas 2D simulation code from a PaperSpec."""
    if req.spec.gate and req.spec.gate.simulatable is False:
        raise HTTPException(
            status_code=400,
            detail="Spec was marked not simulatable at toy scale by Gate 3.",
        )

    spec_digest = hashlib.sha256(req.spec.model_dump_json().encode("utf-8")).hexdigest()[:16]
    if not req.bypass_cache and spec_digest in CODE_CACHE:
        cached = CODE_CACHE[spec_digest]
        logger.info("Serving CODE_CACHE hit for %s", spec_digest)
        return CodeResponse(
            code=cached["code"],
            cached=True,
            model=cached["model"],
            purpose=f"{cached['purpose']} (memory cache)",
            ms=0,
            gemini=GeminiCallMeta(
                model=cached["model"],
                purpose=f"{cached['purpose']} (memory cache)",
                ms=0,
                fallback_from=cached.get("fallback_from"),
            ),
            trace=TraceInfo(
                stage=cached.get("stage", "write_code"),
                model=cached["model"],
                fell_back=bool(cached.get("fell_back", False)),
                ms=0,
                fallback_from=cached.get("fallback_from"),
            ),
        )

    logger.info("Generating simulation code for %r (key=%s)", req.spec.title, spec_digest)
    try:
        code, meta = await run_in_threadpool(generate_sim_code, req.spec)
    except Exception as exc:
        logger.exception("Gemini code generation failed")
        raise HTTPException(
            status_code=500,
            detail=f"Gemini code generation failed: {exc}",
        ) from exc

    CODE_CACHE[spec_digest] = {
        "code": code,
        "stage": meta["stage"],
        "model": meta["model"],
        "fell_back": meta["fell_back"],
        "purpose": meta["purpose"],
        "fallback_from": meta.get("fallback_from"),
    }

    return CodeResponse(
        code=code,
        cached=False,
        model=meta["model"],
        purpose=meta["purpose"],
        ms=meta["ms"],
        gemini=GeminiCallMeta(
            model=meta["model"],
            purpose=meta["purpose"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
        trace=TraceInfo(
            stage=meta["stage"],
            model=meta["model"],
            fell_back=meta["fell_back"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
    )
