"""arXiv URL parsing and PDF download / validation utilities."""

from __future__ import annotations

import hashlib
import re
from typing import Optional

import httpx

MAX_PDF_BYTES = 35 * 1024 * 1024  # 35 MB safety cap for inline base64 Interactions API

_ARXIV_PATTERNS = [
    re.compile(r"arxiv\.org/(?:abs|pdf|html)/([0-9]{4}\.[0-9]{4,5})(?:v[0-9]+)?", re.IGNORECASE),
    re.compile(r"arxiv\.org/(?:abs|pdf|html)/([a-z\-]+(?:\.[A-Z]{2})?/[0-9]{7})(?:v[0-9]+)?", re.IGNORECASE),
    re.compile(r"^(?:arxiv:)?([0-9]{4}\.[0-9]{4,5})(?:v[0-9]+)?$", re.IGNORECASE),
    re.compile(r"^(?:arxiv:)?([a-z\-]+(?:\.[A-Z]{2})?/[0-9]{7})(?:v[0-9]+)?$", re.IGNORECASE),
]


def extract_arxiv_id(raw: str) -> Optional[str]:
    """Extract a normalized versionless arXiv identifier (e.g. '1706.03762') from a URL or ID string."""
    text = re.split(r"[?#]", raw.strip(), maxsplit=1)[0].rstrip("/")
    if not text:
        return None
    if text.lower().endswith(".pdf"):
        text = text[:-4]
    for pattern in _ARXIV_PATTERNS:
        match = pattern.search(text)
        if match:
            return re.sub(r"v[0-9]+$", "", match.group(1), flags=re.IGNORECASE)
    return None


async def fetch_arxiv_pdf(arxiv_url: str) -> tuple[bytes, str, str]:
    """Download a paper PDF from https://arxiv.org/pdf/<id>."""
    arxiv_id = extract_arxiv_id(arxiv_url)
    if not arxiv_id:
        raise ValueError(
            "Invalid arXiv link or ID. Expected e.g. 'https://arxiv.org/abs/1412.6980' or '1412.6980'."
        )

    pdf_url = f"https://arxiv.org/pdf/{arxiv_id}"
    headers = {"User-Agent": "Paper-to-Playground/0.1 (+https://github.com/ShreyanshGoyal/paper-playground)"}

    async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
        resp = await client.get(pdf_url, headers=headers)
        resp.raise_for_status()
        pdf_bytes = resp.content

    if not pdf_bytes or not pdf_bytes.startswith(b"%PDF"):
        raise ValueError(f"Downloaded content from {pdf_url} is not a valid PDF document.")
    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise ValueError(f"PDF exceeds {MAX_PDF_BYTES // (1024 * 1024)} MB limit.")

    paper_key = f"arxiv-{arxiv_id.replace('/', '_')}"
    return pdf_bytes, paper_key, f"arXiv:{arxiv_id}"


def validate_uploaded_pdf(pdf_bytes: bytes, filename: Optional[str]) -> tuple[bytes, str, str]:
    """Validate an uploaded PDF and compute a deterministic paper key."""
    if not pdf_bytes:
        raise ValueError("Uploaded PDF file is empty.")
    if not pdf_bytes.startswith(b"%PDF"):
        raise ValueError("Uploaded file is not a valid PDF (missing %PDF header).")
    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise ValueError(f"Uploaded PDF exceeds {MAX_PDF_BYTES // (1024 * 1024)} MB limit.")

    digest = hashlib.sha256(pdf_bytes).hexdigest()[:12]
    return pdf_bytes, f"pdf-{digest}", (filename or "uploaded.pdf")
