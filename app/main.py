"""FastAPI entrypoint for Paper-to-Playground."""

from __future__ import annotations

import hashlib
import hmac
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
IP_HOURLY_LIMIT = 6
IP_HOURLY_RAW_CALL_LIMIT = 24
run_cache = RunCache(DEV_CACHE_DIR / "runs")

DEMO_CACHE_ALIASES = {
    "adam": "adam",
    "1412.6980": "adam",
    "arxiv-1412.6980": "adam",
    "clr": "clr",
    "1506.01186": "clr",
    "arxiv-1506.01186": "clr",
    "nucleus": "nucleus",
    "1904.09751": "nucleus",
    "arxiv-1904.09751": "nucleus",
    "gpt3": "gpt3",
    "2005.14165": "gpt3",
    "arxiv-2005.14165": "gpt3",
    "attention": "attention",
    "1706.03762": "attention",
    "arxiv-1706.03762": "attention",
}

# In-memory caches & rate-limit state (stateless-safe per Cloud Run instance)
SPEC_CACHE: dict[tuple[str, str], dict[str, Any]] = {}
CODE_CACHE: dict[tuple[str, str], dict[str, Any]] = {}
LAST_SPEC_CALL_TS: dict[str, float] = {}
IP_FRESH_RUN_TS: dict[str, list[tuple[float, str]]] = {}
_LOGGED_XFF_ONCE = False

app = FastAPI(title="Paper-to-Playground", version="0.4.0")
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


def _signing_key() -> bytes:
    secret = os.getenv("GEMINI_API_KEY", "")
    if not secret:
        raise RuntimeError("GEMINI_API_KEY is required for run signing.")
    return hashlib.sha256(f"p2p-run-sign:{secret}".encode("utf-8")).digest()


def sign_code(paper_key: str, code: str) -> str:
    return hmac.new(
        _signing_key(),
        f"{paper_key}\n{code}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def sign_spec(paper_key: str, spec: PaperSpec) -> str:
    canonical = json.dumps(spec.model_dump(), sort_keys=True, separators=(",", ":"))
    return hmac.new(
        _signing_key(),
        f"{paper_key}\n{canonical}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _daily_spend_cap() -> float:
    try:
        return float(os.getenv("DAILY_SPEND_CAP_USD", "8"))
    except ValueError:
        return 8.0


def _maybe_log_xff(request: Request) -> None:
    global _LOGGED_XFF_ONCE
    xff = request.headers.get("x-forwarded-for")
    if xff and not _LOGGED_XFF_ONCE:
        _LOGGED_XFF_ONCE = True
        logger.info("Observed raw X-Forwarded-For header: %r", xff)


def _client_ip(request: Request) -> str:
    _maybe_log_xff(request)
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        if parts:
            return parts[-1]
    return request.client.host if request.client else "unknown"


def _enforce_spend_cap_sync() -> None:
    cap = _daily_spend_cap()
    if cap <= 0:
        return
    spent = run_cache.get_daily_spend()
    if spent >= cap:
        raise HTTPException(
            status_code=429,
            detail="Daily demo budget reached, try a cached paper",
        )


def _enforce_ip_hourly_limit(request: Request, paper_key: str = "") -> None:
    ip = _client_ip(request)
    now = time.monotonic()
    recent = [(ts, pk) for (ts, pk) in IP_FRESH_RUN_TS.get(ip, []) if (now - ts) < 3600.0]
    distinct_keys = {pk for (_ts, pk) in recent if pk}
    unkeyed_count = sum(1 for (_ts, pk) in recent if not pk)
    effective_runs = len(distinct_keys) + unkeyed_count
    is_new_run = not paper_key or paper_key not in distinct_keys

    if (is_new_run and effective_runs >= IP_HOURLY_LIMIT) or len(recent) >= IP_HOURLY_RAW_CALL_LIMIT:
        IP_FRESH_RUN_TS[ip] = recent
        raise HTTPException(
            status_code=429,
            detail="Hourly limit reached (6 fresh runs/hour per IP). Try a cached example paper.",
        )
    recent.append((now, paper_key))
    IP_FRESH_RUN_TS[ip] = recent


def _read_demo_cache_by_key(paper_key: str) -> dict[str, Any] | None:
    alias = DEMO_CACHE_ALIASES.get(paper_key.strip().lower())
    if not alias:
        return None
    path = DEMO_CACHE_DIR / f"{alias}.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Failed reading demo_cache %s: %s", path, exc)
        return None


def sign_trace(paper_key: str, stage: str, model: str, cost_usd: float, ms: int) -> str:
    msg = f"{paper_key}\n{stage}\n{model}\n{cost_usd:.6f}\n{ms}".encode("utf-8")
    return hmac.new(_signing_key(), msg, hashlib.sha256).hexdigest()


def _recompute_signed_cost(paper_key: str, trace_events: list[dict[str, Any]]) -> float:
    total = 0.0
    seen_sigs: set[str] = set()

    def _check_entry(meta: Any) -> None:
        nonlocal total
        if not isinstance(meta, dict):
            return
        sig = meta.get("sig")
        if not isinstance(sig, str) or not sig or sig in seen_sigs:
            return
        stage = str(meta.get("stage") or "")
        model = str(meta.get("model") or "")
        try:
            cost_val = float(meta.get("cost_usd", 0.0))
            ms_val = int(meta.get("ms", 0))
        except (TypeError, ValueError):
            return
        expected = sign_trace(paper_key, stage, model, cost_val, ms_val)
        if hmac.compare_digest(sig, expected):
            seen_sigs.add(sig)
            total += max(0.0, cost_val)

    for ev in trace_events or []:
        if not isinstance(ev, dict):
            continue
        updates = ev.get("updates")
        if not isinstance(updates, dict):
            continue
        meta = updates.get("meta")
        if not isinstance(meta, dict):
            continue
        if isinstance(meta.get("signed_traces"), list):
            for sub in meta["signed_traces"]:
                _check_entry(sub)
        else:
            _check_entry(meta)
    return round(total, 6)


def _trace_from_meta(meta: dict[str, Any], *, paper_key: str = "", cached: bool = False) -> TraceInfo:
    stage = str(meta.get("stage", "extract_spec"))
    model = str(meta["model"])
    ms_val = 0 if cached else int(meta.get("ms", 0))
    cost_val = 0.0 if cached else float(meta.get("cost_usd", 0.0))
    return TraceInfo(
        stage=stage,
        model=model,
        fell_back=bool(meta.get("fell_back", False)),
        ms=ms_val,
        fallback_from=meta.get("fallback_from"),
        input_tokens=0 if cached else int(meta.get("input_tokens", 0)),
        output_tokens=0 if cached else int(meta.get("output_tokens", 0)),
        thought_tokens=0 if cached else int(meta.get("thought_tokens", 0)),
        cost_usd=cost_val,
        sig=sign_trace(paper_key, stage, model, cost_val, ms_val),
    )


@app.get("/")
async def index() -> FileResponse:
    """Serve the single-page frontend."""
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
async def health(request: Request) -> dict[str, Any]:
    """Health check and runtime configuration summary."""
    _maybe_log_xff(request)
    daily_spend = await run_in_threadpool(run_cache.get_daily_spend)
    return {
        "status": "ok",
        "service": "paper-to-playground",
        "milestone": "M4",
        "prompt_version": PROMPT_VERSION,
        "cache_backend": run_cache.backend_name(),
        "daily_spend_usd": round(daily_spend, 4),
        "daily_spend_cap_usd": _daily_spend_cap(),
        "gemini_key_configured": bool(os.getenv("GEMINI_API_KEY")),
        "models": {
            "spec": os.getenv("MODEL_SPEC", MODEL_SPEC),
            "code": os.getenv("MODEL_CODE", MODEL_CODE),
            "fast": os.getenv("MODEL_FAST", MODEL_FAST),
        },
    }


@app.get("/api/cache/{paper_key}")
async def get_demo_cache(paper_key: str) -> dict[str, Any]:
    """Return a pre-generated demo run from the committed /demo_cache folder."""
    raw_key = paper_key.strip().lower()
    alias = DEMO_CACHE_ALIASES.get(raw_key)
    if not alias:
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", paper_key):
            raise HTTPException(status_code=400, detail="Invalid paper_key.")
        alias = paper_key
    path = DEMO_CACHE_DIR / f"{alias}.json"
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"Demo cache '{paper_key}' not found.")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        data["source"] = "demo_cache"
        return data
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed reading demo cache '{paper_key}': {exc}") from exc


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

    # Server-side completed-run cache (GCS/local) + committed demo_cache fallback BEFORE PDF/Gemini
    if not force and not bypass_cache:
        saved_run = await run_in_threadpool(run_cache.get_run, paper_key, active_model, PROMPT_VERSION)
        cache_source = run_cache.backend_name()
        if saved_run is None:
            saved_run = _read_demo_cache_by_key(paper_key)
            cache_source = "demo_cache"
        if saved_run is not None and "spec" in saved_run:
            saved_spec = PaperSpec.model_validate(saved_run["spec"])
            purpose = f"Loaded full run from cache ({cache_source})"
            return SpecResponse(
                spec=saved_spec,
                paper_key=paper_key,
                spec_sig=sign_spec(paper_key, saved_spec),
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
                    sig=sign_trace(paper_key, "extract_spec", saved_run.get("model", active_model), 0.0, 0),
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
                spec_sig=sign_spec(paper_key, cached_entry["spec"]),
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
                trace=_trace_from_meta(cached_entry, paper_key=paper_key, cached=True),
            )

    # Enforce global spend cap + per-IP hourly limit before fresh PDF/Gemini work
    await run_in_threadpool(_enforce_spend_cap_sync)
    _enforce_ip_hourly_limit(request, paper_key)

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
    await run_in_threadpool(run_cache.add_daily_spend, meta["cost_usd"], meta["stage"], meta["model"])

    return SpecResponse(
        spec=spec,
        paper_key=paper_key,
        spec_sig=sign_spec(paper_key, spec),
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
        trace=_trace_from_meta(meta, paper_key=paper_key, cached=False),
    )


@app.post("/api/code", response_model=CodeResponse)
async def create_code(req: CodeRequest, request: Request) -> CodeResponse:
    """Generate self-contained Canvas 2D simulation code from a PaperSpec."""
    if not req.paper_key or not req.spec_sig or not hmac.compare_digest(req.spec_sig, sign_spec(req.paper_key, req.spec)):
        raise HTTPException(status_code=403, detail="Invalid or missing spec_sig.")

    if req.spec.gate and req.spec.gate.simulatable is False:
        raise HTTPException(
            status_code=400,
            detail="Spec was marked not simulatable at toy scale by Gate 3.",
        )

    force = _truthy(request.query_params.get("force")) or req.force
    key_id = req.paper_key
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
                paper_key=key_id,
                code_sig=sign_code(key_id, cached["code"]),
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
                trace=_trace_from_meta(cached, paper_key=key_id, cached=True),
            )

    await run_in_threadpool(_enforce_spend_cap_sync)
    _enforce_ip_hourly_limit(request, key_id)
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
    await run_in_threadpool(run_cache.add_daily_spend, meta["cost_usd"], meta["stage"], meta["model"])

    return CodeResponse(
        code=code,
        paper_key=key_id,
        code_sig=sign_code(key_id, code),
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
        trace=_trace_from_meta(meta, paper_key=key_id, cached=False),
    )


@app.post("/api/repair", response_model=RepairResponse)
async def repair_code(req: RepairRequest, request: Request) -> RepairResponse:
    """Repair simulation JS based on runtime errors, budget issues, or failing claims (max 2 rounds)."""
    if not req.paper_key or not req.spec_sig or not hmac.compare_digest(req.spec_sig, sign_spec(req.paper_key, req.spec)):
        raise HTTPException(status_code=403, detail="Invalid or missing spec_sig.")
    if not req.code_sig or not hmac.compare_digest(req.code_sig, sign_code(req.paper_key, req.code)):
        raise HTTPException(status_code=403, detail="Invalid or missing code_sig.")

    if req.round < 1 or req.round > 2:
        raise HTTPException(
            status_code=400,
            detail="Repair round must be 1 or 2 (hard cap: 2 rounds).",
        )
    if not req.failures:
        raise HTTPException(status_code=400, detail="Provide at least one failure to repair.")

    await run_in_threadpool(_enforce_spend_cap_sync)
    _enforce_ip_hourly_limit(request, req.paper_key)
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

    await run_in_threadpool(run_cache.add_daily_spend, meta["cost_usd"], meta["stage"], meta["model"])

    return RepairResponse(
        code=repaired_code,
        code_sig=sign_code(req.paper_key, repaired_code),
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
        trace=_trace_from_meta(meta, paper_key=req.paper_key, cached=False),
    )


@app.post("/api/runs/save")
async def save_completed_run(req: SaveRunRequest) -> dict[str, Any]:
    """Save a completed run after verifying server-issued HMAC spec_sig, code_sig, and signed trace costs."""
    if not req.paper_key or not req.spec_sig:
        raise HTTPException(status_code=403, detail="Missing paper_key or spec_sig.")

    if not hmac.compare_digest(req.spec_sig, sign_spec(req.paper_key, req.spec)):
        raise HTTPException(status_code=403, detail="Invalid spec_sig.")

    is_gate_rejected = bool(req.spec.gate and req.spec.gate.simulatable is False)
    if is_gate_rejected:
        if req.code:
            raise HTTPException(status_code=403, detail="Gate-rejected runs cannot include simulation code.")
    else:
        if not req.code_sig or not hmac.compare_digest(req.code_sig, sign_code(req.paper_key, req.code)):
            raise HTTPException(status_code=403, detail="Invalid code_sig.")

    active_model = os.getenv("MODEL_SPEC", MODEL_SPEC)
    new_passed = sum(1 for v in req.verification if isinstance(v, dict) and v.get("passed"))
    existing = await run_in_threadpool(run_cache.get_run, req.paper_key, active_model, PROMPT_VERSION)
    if existing is not None:
        old_passed = sum(
            1 for v in existing.get("verification", []) if isinstance(v, dict) and v.get("passed")
        )
        if new_passed < old_passed:
            logger.info(
                "Skipping cache overwrite for %s: new passed=%d < existing passed=%d",
                req.paper_key,
                new_passed,
                old_passed,
            )
            return {
                "ok": True,
                "overwritten": False,
                "kept_existing": True,
                "existing_passed": old_passed,
                "new_passed": new_passed,
                "backend": run_cache.backend_name(),
                "total_cost_usd": float(existing.get("total_cost_usd", 0.0)),
                "saved_at": existing.get("saved_at", ""),
            }

    verified_cost = _recompute_signed_cost(req.paper_key, req.trace)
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
        total_cost_usd=verified_cost,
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
        "overwritten": True,
        "key": key,
        "backend": run_cache.backend_name(),
        "total_cost_usd": verified_cost,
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
