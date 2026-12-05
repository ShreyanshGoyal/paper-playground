"""Gemini Interactions API wrapper with automatic neon -> hydrogen fallback."""

from __future__ import annotations

import base64
import logging
import os
import time
from typing import Any, Optional

from google import genai

from app.prompts import (
    CODE_SYSTEM_INSTRUCTION,
    SPEC_SYSTEM_INSTRUCTION,
    SPEC_USER_PROMPT,
    build_code_user_prompt,
)
from app.schemas import PaperSpec, RawCodeOutput, RawPaperSpec

logger = logging.getLogger("paper_playground.gemini")

_FALLBACK_KEYWORDS = (
    "permission",
    "tier",
    "billing",
    "paid",
    "forbidden",
    "unauthorized",
    "access",
    "not found",
    "not allowed",
    "quota",
    "unavailable",
    "does not have access",
    "model_not_found",
)


def get_client() -> genai.Client:
    """Create a Google GenAI client using GEMINI_API_KEY from the environment."""
    if not os.getenv("GEMINI_API_KEY"):
        raise RuntimeError("GEMINI_API_KEY is not configured in the environment.")
    return genai.Client()


def extract_interaction_text(interaction: Any) -> tuple[str, str]:
    """Read response text from interaction.output_text, falling back to interaction.steps."""
    output_text = getattr(interaction, "output_text", None)
    if isinstance(output_text, str) and output_text.strip():
        return output_text, "output_text"

    steps = getattr(interaction, "steps", None) or []
    parts: list[str] = []
    for step in steps:
        if getattr(step, "type", None) != "model_output":
            continue
        for item in getattr(step, "content", None) or []:
            if getattr(item, "type", None) == "text":
                text = getattr(item, "text", None)
                if isinstance(text, str) and text:
                    parts.append(text)

    joined = "".join(parts)
    if joined.strip():
        return joined, "steps"

    status = getattr(interaction, "status", None)
    errors = getattr(interaction, "errors", None)
    raise RuntimeError(
        f"Gemini interaction returned empty text (status={status!r}, errors={errors!r})."
    )


def _should_fallback(exc: Exception) -> bool:
    """Detect tier/permission/model-availability errors that warrant falling back to hydrogen."""
    status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if status_code in (403, 404, 429):
        return True
    msg = str(exc).lower()
    return any(keyword in msg for keyword in _FALLBACK_KEYWORDS)


def create_interaction_text(
    *,
    stage: str = "extract_spec",
    primary_model: str,
    fallback_model: str,
    purpose: str,
    system_instruction: str,
    input_payload: Any,
    json_schema: Optional[dict] = None,
    thinking_level: Optional[str] = "medium",
) -> tuple[str, dict]:
    """Execute client.interactions.create with automatic model fallback and timing."""
    client = get_client()
    t0 = time.perf_counter()
    used_model = primary_model
    fallback_from: Optional[str] = None

    def _invoke(model_name: str) -> Any:
        kwargs: dict[str, Any] = {
            "model": model_name,
            "system_instruction": system_instruction,
            "input": input_payload,
            "store": False,
        }
        if json_schema is not None:
            kwargs["response_format"] = {
                "type": "text",
                "mime_type": "application/json",
                "schema": json_schema,
            }
        if thinking_level:
            kwargs["generation_config"] = {"thinking_level": thinking_level}
        return client.interactions.create(**kwargs)

    try:
        interaction = _invoke(primary_model)
    except Exception as exc:
        if primary_model != fallback_model and _should_fallback(exc):
            logger.warning(
                "Model %s failed (%s); falling back to %s for '%s'",
                primary_model,
                exc,
                fallback_model,
                purpose,
            )
            used_model = fallback_model
            fallback_from = primary_model
            interaction = _invoke(fallback_model)
        else:
            raise

    ms = int((time.perf_counter() - t0) * 1000)
    text, text_source = extract_interaction_text(interaction)
    logger.info(
        "Gemini call ok: model=%s source=%s ms=%d purpose=%r",
        used_model,
        text_source,
        ms,
        purpose,
    )
    return text, {
        "stage": stage,
        "model": used_model,
        "fell_back": bool(fallback_from),
        "purpose": purpose,
        "ms": ms,
        "fallback_from": fallback_from,
    }


def extract_spec_from_pdf(pdf_bytes: bytes) -> tuple[PaperSpec, dict]:
    """Read a PDF paper via Gemini Interactions API and return a normalized PaperSpec."""
    primary = os.getenv("MODEL_SPEC", "gemini-4-neon")
    fallback = os.getenv("MODEL_FAST", "gemini-4-hydrogen")
    b64_pdf = base64.b64encode(pdf_bytes).decode("utf-8")

    raw_text, meta = create_interaction_text(
        stage="extract_spec",
        primary_model=primary,
        fallback_model=fallback,
        purpose="Extract simulation spec & claims from paper",
        system_instruction=SPEC_SYSTEM_INSTRUCTION,
        input_payload=[
            {
                "type": "document",
                "data": b64_pdf,
                "mime_type": "application/pdf",
            },
            {"type": "text", "text": SPEC_USER_PROMPT},
        ],
        json_schema=RawPaperSpec.model_json_schema(),
        thinking_level="medium",
    )

    raw_spec = RawPaperSpec.model_validate_json(raw_text)
    return raw_spec.to_canonical(), meta


def _strip_code_fences(code: str) -> str:
    """Remove accidental markdown code fences around generated JS."""
    text = code.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    return text


def generate_sim_code(spec: PaperSpec) -> tuple[str, dict]:
    """Generate self-contained Canvas 2D simulation JS from a PaperSpec."""
    primary = os.getenv("MODEL_CODE", "gemini-4-neon")
    fallback = os.getenv("MODEL_FAST", "gemini-4-hydrogen")

    raw_text, meta = create_interaction_text(
        stage="write_code",
        primary_model=primary,
        fallback_model=fallback,
        purpose="Generate Canvas 2D simulation code",
        system_instruction=CODE_SYSTEM_INSTRUCTION,
        input_payload=build_code_user_prompt(spec),
        json_schema=RawCodeOutput.model_json_schema(),
        thinking_level="medium",
    )

    parsed = RawCodeOutput.model_validate_json(raw_text)
    code = _strip_code_fences(parsed.code)
    if "createSim" not in code or "render" not in code:
        raise RuntimeError("Generated code is missing required createSim() or render() function.")
    if "Math.random" in code:
        logger.warning("Generated code contains Math.random(); sandbox/repair may need to enforce rand().")
    return code, meta
