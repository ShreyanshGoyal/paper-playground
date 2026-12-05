# Paper-to-Playground

**Don't read the paper. Play with it, and see the app prove the simulation matches the paper.**

Drop in a research paper (arXiv link or PDF). Gemini reads it, extracts the core mechanism and testable claims, generates a live interactive browser simulation, runs headless claim checks against the paper's assertions, and repairs the simulation if any claim fails.

## Who It's For
Students, ML engineers, and researchers who want to *play with* a paper's mechanism and parameters instead of only reading equations—while seeing automated verification that the simulation actually reproduces the paper's claims.

## How it works

```mermaid
flowchart LR
    N1["1 Paper in"] --> N2["2 Gemini: extract spec"]
    N2 --> N3{"3 Gate: simulatable at toy scale?"}
    N3 -->|no| N3B["Explain why + closest toy mechanism (stop)"]
    N3 -->|yes| N4["4 Gemini: write sim code"]
    N4 --> N5["5 Sandbox: load + budget check"]
    N5 --> N6["6 Verify claims, seed 42"]
    N6 -->|all pass| N8["8 Playground ready"]
    N6 -->|fail / error / too slow| N7["7 Gemini: repair"]
    N7 -->|"max 2 rounds"| N5
```

## Architecture

```mermaid
flowchart LR
    U["User (arXiv URL or PDF)"] --> FE["Static Frontend Orchestrator"]
    FE -->|"POST /api/spec"| BE["FastAPI Stateless Service"]
    FE -->|"POST /api/code"| BE
    FE -->|"POST /api/repair"| BE
    FE -->|"GET /api/cache/{key}"| CACHE["/demo_cache JSON"]
    BE -->|"Interactions API (PDF + Schema)"| GEM["Gemini (gemini-4-neon / gemini-4-hydrogen)"]
    FE -->|"postMessage (load, set_params, run_claim, seed=42)"| SB["Sandboxed Iframe (CSP: default-src 'none')"]
    SB -->|"metrics, claim_result, error"| FE
    FE -->|"Numeric Claim Checks (pass/fail)"| UI["Claims + Show Me + Repair Log"]
```

## What Gemini Does
*(Implemented across M1–M3)*
1. **Paper Specification (`/api/spec`)**: Reads the paper PDF via the Gemini Interactions API (`client.interactions.create`) with structured JSON output to extract parameters, update rules, metrics, and 2–4 testable claims with page/section references.
2. **Simulation Synthesis (`/api/code`)**: Generates a self-contained Canvas 2D JavaScript simulation implementing `createSim(params, rand)` and `render(ctx, width, height, state)`.
3. **Self-Repair (`/api/repair`)**: Receives runtime errors or failing claim measurements vs. expected thresholds and produces a corrected simulation (up to 2 repair rounds).

## The Hard Part and How We Checked It
*(Completed in M3–M4)*
- **Sandboxed Execution**: Generated JavaScript never executes on the parent page; it runs strictly inside `<iframe sandbox="allow-scripts">` with CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`.
- **Seeded Determinism**: Both headless verification and "Show me" / Reset use `mulberry32(42)` so visual playback matches what passed verification.
- **Numeric Claim Harness & Repair Loop**: Parent-side checks evaluate `gt`, `lt`, `between`, `increases`, `decreases`, and `converges` over returned metric series, triggering up to 2 Gemini repair rounds on failure.

## Run Locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
# Edit .env and add your GEMINI_API_KEY

uvicorn app.main:app --reload --port 8080
```

Open `http://localhost:8080`.

## Deploy to Google Cloud Run

```bash
gcloud config set project gdp-event-gqoa6u
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com

printf '%s' 'YOUR_GEMINI_API_KEY' | gcloud secrets create gemini-api-key --data-file=- --replication-policy="automatic"

gcloud run deploy paper-playground \
  --source . \
  --region asia-southeast1 \
  --timeout=300 \
  --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest
```

## License
Apache License 2.0 — see [LICENSE](LICENSE).
