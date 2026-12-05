"""FastAPI entrypoint for Paper-to-Playground."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.gemini_client import extract_spec_from_pdf, generate_sim_code, repair_sim_code
from app.paper import extract_arxiv_id, fetch_arxiv_pdf, validate_uploaded_pdf
from app.prompts import PROMPT_VERSION
from app.run_cache import RunCache
from app.schemas import (
    CodeRequest,
    CodeResponse,
    GeminiCallMeta,
    PaperSpec,
    RepairRequest,
    RepairResponse,
    SaveRunRequest,
    SavedRunPayload,
    SpecResponse,
    TraceInfo,
)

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
DEV_CACHE_DIR = BASE_DIR / "dev_cache"
FIXTURES_DIR = BASE_DIR / "tests" / "fixtures"

SPEC_COOLDOWN_SECONDS = 60.0
run_cache = RunCache(DEV_CACHE_DIR / "runs")

# In-memory caches & rate-limit state (stateless-safe per Cloud Run instance)
SPEC_CACHE: dict[tuple[str, str], dict[str, Any]] = {}
CODE_CACHE: dict[tuple[str, str], dict[str, Any]] = {}
LAST_SPEC_CALL_TS: dict[str, float] = {}

app = FastAPI(title="Paper-to-Playground", version="0.3.1")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _truthy(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val != 0
    if isinstance(val, str):
        return val.strip().lower() in ("1", "true", "yes", "on")
    return False


def _dev_cache_enabled() -> bool:
    return not bool(os.getenv("K_SERVICE")) and os.getenv("DEV_CACHE_ENABLED", "1") != "0"


def _dev_cache_path(kind: str, key: str, model: str) -> Path:
    safe_key = re.sub(r"[^a-zA-Z0-9._-]+", "_", key).strip("_") or "item"
    safe_model = re.sub(r"[^a-zA-Z0-9._-]+", "_", model).strip("_") or "model"
    return DEV_CACHE_DIR / f"{kind}__{safe_key}__{safe_model}.json"


def _read_dev_cache(path: Path) -> dict[str, Any] | None:
    if not _dev_cache_enabled() or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Failed reading dev_cache %s: %s", path, exc)
        return None


def _write_dev_cache(path: Path, payload: dict[str, Any]) -> None:
    if not _dev_cache_enabled():
        return
    try:
        DEV_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    except Exception as exc:
        logger.warning("Failed writing dev_cache %s: %s", path, exc)


def _trace_from_meta(meta: dict[str, Any], *, cached: bool = False) -> TraceInfo:
    return TraceInfo(
        stage=meta.get("stage", "extract_spec"),
        model=meta["model"],
        fell_back=bool(meta.get("fell_back", False)),
        ms=0 if cached else int(meta.get("ms", 0)),
        fallback_from=meta.get("fallback_from"),
        input_tokens=0 if cached else int(meta.get("input_tokens", 0)),
        output_tokens=0 if cached else int(meta.get("output_tokens", 0)),
        thought_tokens=0 if cached else int(meta.get("thought_tokens", 0)),
        cost_usd=0.0 if cached else float(meta.get("cost_usd", 0.0)),
    )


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
        "milestone": "M3",
        "prompt_version": PROMPT_VERSION,
        "cache_backend": run_cache.backend_name(),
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
    force = _truthy(request.query_params.get("force"))
    uploaded_file: UploadFile | None = None

    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_url = form.get("arxiv_url")
        if isinstance(raw_url, str):
            arxiv_url = raw_url.strip()
        bypass_cache = _truthy(form.get("bypass_cache"))
        force = force or _truthy(form.get("force"))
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
        bypass_cache = _truthy(body.get("bypass_cache"))
        force = force or _truthy(body.get("force"))

    if not arxiv_url and uploaded_file is None:
        raise HTTPException(
            status_code=400,
            detail="Provide either 'arxiv_url' or an uploaded PDF 'file'.",
        )

    active_model = os.getenv("MODEL_SPEC", MODEL_SPEC)
    pdf_bytes: bytes | None = None
    paper_key = ""
    source_label = ""

    try:
        if uploaded_file is not None:
            pdf_bytes = await uploaded_file.read()
            pdf_bytes, paper_key, source_label = validate_uploaded_pdf(
                pdf_bytes, getattr(uploaded_file, "filename", None)
            )
        else:
            arxiv_id = extract_arxiv_id(arxiv_url)
            if not arxiv_id:
                raise ValueError(
                    "Invalid arXiv link or ID. Expected e.g. 'https://arxiv.org/abs/1412.6980' or '1412.6980'."
                )
            paper_key = f"arxiv-{arxiv_id.replace('/', '_')}"
            source_label = f"arXiv:{arxiv_id}"
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Server-side completed-run cache check BEFORE PDF download or Gemini calls
    if not force and not bypass_cache:
        saved_run = await run_in_threadpool(run_cache.get_run, paper_key, active_model, PROMPT_VERSION)
        if saved_run is not None and "spec" in saved_run:
            saved_spec = PaperSpec.model_validate(saved_run["spec"])
            purpose = f"Loaded full run from cache ({run_cache.backend_name()})"
            return SpecResponse(
                spec=saved_spec,
                paper_key=paper_key,
                cached=True,
                cached_run=saved_run,
                model=saved_run.get("model", active_model),
                purpose=purpose,
                ms=0,
                gemini=GeminiCallMeta(
                    model=saved_run.get("model", active_model),
                    purpose=purpose,
                    ms=0,
                ),
                trace=TraceInfo(
                    stage="extract_spec",
                    model=saved_run.get("model", active_model),
                    fell_back=False,
                    ms=0,
                    cost_usd=0.0,
                ),
            )

    cache_key = (paper_key, active_model)
    dev_path = _dev_cache_path("spec", paper_key, active_model)

    if not force and not bypass_cache:
        cached_entry = SPEC_CACHE.get(cache_key)
        cache_label = "memory cache"
        if cached_entry is None:
            disk_entry = _read_dev_cache(dev_path)
            if disk_entry is not None and "spec" in disk_entry:
                disk_entry["spec"] = PaperSpec.model_validate(disk_entry["spec"])
                SPEC_CACHE[cache_key] = disk_entry
                cached_entry = disk_entry
                cache_label = "dev_cache"

        if cached_entry is not None:
            logger.info("Serving %s spec hit for %s (%s)", cache_label, paper_key, active_model)
            purpose = f"{cached_entry['purpose']} ({cache_label})"
            return SpecResponse(
                spec=cached_entry["spec"],
                paper_key=paper_key,
                cached=True,
                model=cached_entry["model"],
                purpose=purpose,
                ms=0,
                gemini=GeminiCallMeta(
                    model=cached_entry["model"],
                    purpose=purpose,
                    ms=0,
                    fallback_from=cached_entry.get("fallback_from"),
                ),
                trace=_trace_from_meta(cached_entry, cached=True),
            )

    if pdf_bytes is None:
        try:
            pdf_bytes, paper_key, source_label = await fetch_arxiv_pdf(arxiv_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Failed to download PDF from arXiv: {exc}",
            ) from exc

    if not force:
        now = time.monotonic()
        last_ts = LAST_SPEC_CALL_TS.get(paper_key)
        if last_ts is not None and (now - last_ts) < SPEC_COOLDOWN_SECONDS:
            remaining = int(SPEC_COOLDOWN_SECONDS - (now - last_ts)) + 1
            raise HTTPException(
                status_code=429,
                detail=f"Cooldown active: /api/spec already called for {paper_key} within 60s ({remaining}s left). Pass force=1 to override.",
            )
        LAST_SPEC_CALL_TS[paper_key] = now
    else:
        LAST_SPEC_CALL_TS[paper_key] = time.monotonic()

    logger.info("Extracting spec for %s (%s, %d bytes, model=%s)", paper_key, source_label, len(pdf_bytes), active_model)
    try:
        spec, meta = await run_in_threadpool(extract_spec_from_pdf, pdf_bytes)
    except Exception as exc:
        logger.exception("Gemini spec extraction failed for %s", paper_key)
        raise HTTPException(
            status_code=500,
            detail=f"Gemini spec extraction failed: {exc}",
        ) from exc

    entry = {
        "spec": spec,
        "stage": meta["stage"],
        "model": meta["model"],
        "fell_back": meta["fell_back"],
        "purpose": meta["purpose"],
        "fallback_from": meta.get("fallback_from"),
        "input_tokens": meta["input_tokens"],
        "output_tokens": meta["output_tokens"],
        "thought_tokens": meta["thought_tokens"],
        "cost_usd": meta["cost_usd"],
    }
    SPEC_CACHE[cache_key] = entry
    _write_dev_cache(
        dev_path,
        {
            **entry,
            "spec": spec.model_dump(),
        },
    )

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
        trace=_trace_from_meta(meta, cached=False),
    )


@app.post("/api/repair", response_model=RepairResponse)
async def repair_code(req: RepairRequest) -> RepairResponse:
    """Repair simulation JS based on runtime errors, budget issues, or failing claims (max 2 rounds)."""
    if req.round < 1 or req.round > 2:
        raise HTTPException(
            status_code=400,
            detail="Repair round must be 1 or 2 (hard cap: 2 rounds).",
        )
    if not req.failures:
        raise HTTPException(status_code=400, detail="Provide at least one failure to repair.")

    logger.info("Repairing simulation for %r (round %d/2, %d failure(s))", req.spec.title, req.round, len(req.failures))
    try:
        repaired_code, fix_summary, meta = await run_in_threadpool(
            repair_sim_code, req.spec, req.code, req.failures, req.round
        )
    except Exception as exc:
        logger.exception("Gemini repair failed on round %d", req.round)
        raise HTTPException(
            status_code=500,
            detail=f"Gemini repair failed: {exc}",
        ) from exc

    return RepairResponse(
        code=repaired_code,
        fix_summary=fix_summary,
        round=req.round,
        model=meta["model"],
        purpose=meta["purpose"],
        ms=meta["ms"],
        gemini=GeminiCallMeta(
            model=meta["model"],
            purpose=meta["purpose"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
        trace=_trace_from_meta(meta, cached=False),
    )


@app.post("/api/runs/save")
async def save_completed_run(req: SaveRunRequest) -> dict[str, Any]:
    """Save a completed run (final spec, final code, verification, repair log, trace) to RunCache."""
    active_model = req.model or os.getenv("MODEL_SPEC", MODEL_SPEC)
    saved_at = datetime.now(timezone.utc).isoformat()
    payload = SavedRunPayload(
        paper_key=req.paper_key,
        arxiv_url=req.arxiv_url,
        model=active_model,
        prompt_version=PROMPT_VERSION,
        spec=req.spec,
        code=req.code,
        verification=req.verification,
        repair_log=req.repair_log,
        trace=req.trace,
        budget=req.budget,
        total_cost_usd=req.total_cost_usd,
        saved_at=saved_at,
    ).model_dump()

    try:
        key = await run_in_threadpool(
            run_cache.save_run, req.paper_key, active_model, PROMPT_VERSION, payload
        )
    except Exception as exc:
        logger.exception("Failed to save completed run for %s", req.paper_key)
        raise HTTPException(status_code=500, detail=f"Failed to save run: {exc}") from exc

    return {
        "ok": True,
        "key": key,
        "backend": run_cache.backend_name(),
        "saved_at": saved_at,
    }


@app.get("/api/fixture/{name}")
async def get_fixture(name: str) -> dict[str, Any]:
    """Return a saved local test fixture (e.g., ?fixture=adam) without calling Gemini."""
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
        raise HTTPException(status_code=400, detail="Invalid fixture name.")
    path = FIXTURES_DIR / f"{name}.json"
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"Fixture '{name}' not found.")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to read fixture '{name}': {exc}") from exc


@app.post("/api/code", response_model=CodeResponse)
async def create_code(req: CodeRequest, request: Request) -> CodeResponse:
    """Generate self-contained Canvas 2D simulation code from a PaperSpec."""
    if req.spec.gate and req.spec.gate.simulatable is False:
        raise HTTPException(
            status_code=400,
            detail="Spec was marked not simulatable at toy scale by Gate 3.",
        )

    force = _truthy(request.query_params.get("force")) or req.force
    spec_digest = hashlib.sha256(req.spec.model_dump_json().encode("utf-8")).hexdigest()[:16]
    key_id = req.paper_key or spec_digest
    active_model = os.getenv("MODEL_CODE", MODEL_CODE)
    cache_key = (key_id, active_model)
    dev_path = _dev_cache_path("code", key_id, active_model)

    if not force and not req.bypass_cache:
        cached = CODE_CACHE.get(cache_key)
        cache_label = "memory cache"
        if cached is None:
            disk_entry = _read_dev_cache(dev_path)
            if disk_entry is not None and "code" in disk_entry:
                CODE_CACHE[cache_key] = disk_entry
                cached = disk_entry
                cache_label = "dev_cache"

        if cached is not None:
            logger.info("Serving %s code hit for %s (%s)", cache_label, key_id, active_model)
            purpose = f"{cached['purpose']} ({cache_label})"
            return CodeResponse(
                code=cached["code"],
                cached=True,
                model=cached["model"],
                purpose=purpose,
                ms=0,
                gemini=GeminiCallMeta(
                    model=cached["model"],
                    purpose=purpose,
                    ms=0,
                    fallback_from=cached.get("fallback_from"),
                ),
                trace=_trace_from_meta(cached, cached=True),
            )

    logger.info("Generating simulation code for %r (key=%s, model=%s)", req.spec.title, key_id, active_model)
    try:
        code, meta = await run_in_threadpool(generate_sim_code, req.spec)
    except Exception as exc:
        logger.exception("Gemini code generation failed")
        raise HTTPException(
            status_code=500,
            detail=f"Gemini code generation failed: {exc}",
        ) from exc

    entry = {
        "code": code,
        "stage": meta["stage"],
        "model": meta["model"],
        "fell_back": meta["fell_back"],
        "purpose": meta["purpose"],
        "fallback_from": meta.get("fallback_from"),
        "input_tokens": meta["input_tokens"],
        "output_tokens": meta["output_tokens"],
        "thought_tokens": meta["thought_tokens"],
        "cost_usd": meta["cost_usd"],
    }
    CODE_CACHE[cache_key] = entry
    _write_dev_cache(dev_path, entry)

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
        trace=_trace_from_meta(meta, cached=False),
    )


@app.post("/api/repair", response_model=RepairResponse)
async def repair_code(req: RepairRequest) -> RepairResponse:
    """Repair simulation JS based on runtime errors, budget issues, or failing claims (max 2 rounds)."""
    if req.round < 1 or req.round > 2:
        raise HTTPException(
            status_code=400,
            detail="Repair round must be 1 or 2 (hard cap: 2 rounds).",
        )
    if not req.failures:
        raise HTTPException(status_code=400, detail="Provide at least one failure to repair.")

    logger.info("Repairing simulation for %r (round %d/2, %d failure(s))", req.spec.title, req.round, len(req.failures))
    try:
        repaired_code, fix_summary, meta = await run_in_threadpool(
            repair_sim_code, req.spec, req.code, req.failures, req.round
        )
    except Exception as exc:
        logger.exception("Gemini repair failed on round %d", req.round)
        raise HTTPException(
            status_code=500,
            detail=f"Gemini repair failed: {exc}",
        ) from exc

    return RepairResponse(
        code=repaired_code,
        fix_summary=fix_summary,
        round=req.round,
        model=meta["model"],
        purpose=meta["purpose"],
        ms=meta["ms"],
        gemini=GeminiCallMeta(
            model=meta["model"],
            purpose=meta["purpose"],
            ms=meta["ms"],
            fallback_from=meta.get("fallback_from"),
        ),
        trace=_trace_from_meta(meta, cached=False),
    )


@app.post("/api/runs/save")
async def save_completed_run(req: SaveRunRequest) -> dict[str, Any]:
    """Save a completed run (final spec, final code, verification, repair log, trace) to RunCache."""
    active_model = req.model or os.getenv("MODEL_SPEC", MODEL_SPEC)
    saved_at = datetime.now(timezone.utc).isoformat()
    payload = SavedRunPayload(
        paper_key=req.paper_key,
        arxiv_url=req.arxiv_url,
        model=active_model,
        prompt_version=PROMPT_VERSION,
        spec=req.spec,
        code=req.code,
        verification=req.verification,
        repair_log=req.repair_log,
        trace=req.trace,
        budget=req.budget,
        total_cost_usd=req.total_cost_usd,
        saved_at=saved_at,
    ).model_dump()

    try:
        key = await run_in_threadpool(
            run_cache.save_run, req.paper_key, active_model, PROMPT_VERSION, payload
        )
    except Exception as exc:
        logger.exception("Failed to save completed run for %s", req.paper_key)
        raise HTTPException(status_code=500, detail=f"Failed to save run: {exc}") from exc

    return {
        "ok": True,
        "key": key,
        "backend": run_cache.backend_name(),
        "saved_at": saved_at,
    }


@app.get("/api/fixture/{name}")
async def get_fixture(name: str) -> dict[str, Any]:
    """Return a saved local test fixture (e.g., ?fixture=adam) without calling Gemini."""
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
        raise HTTPException(status_code=400, detail="Invalid fixture name.")
    path = FIXTURES_DIR / f"{name}.json"
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"Fixture '{name}' not found.")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to read fixture '{name}': {exc}") from exc
