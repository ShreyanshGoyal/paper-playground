# Paper-to-Playground

**Don't read the paper. Play with it, and see the app prove the simulation matches the paper.**

Drop in a research paper (arXiv link or PDF). Gemini reads the PDF, evaluates whether the core mechanism can be faithfully simulated at toy scale, extracts parameters and testable claims with page/equation references, synthesizes a self-contained Canvas 2D simulation, runs headless claim checks inside a sandboxed iframe, and repairs failing simulations automatically (max 2 rounds).

**Live Demo:** https://paper-playground-405714418567.asia-southeast1.run.app

## Who It's For
Students, ML engineers, and researchers who want to *play with* a paper's mechanism and parameters instead of only reading equations—while seeing deterministic proof that the interactive simulation reproduces the paper's quantitative claims.

---

## How It Works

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

![Live Pipeline 4/4 Claims Verified on Adam Optimizer](docs/screenshot-pipeline.png)

---

## Architecture

```mermaid
flowchart LR
    U["User (arXiv URL / PDF / Example Chip)"] --> FE["Static Frontend Orchestrator"]
    FE -->|"POST /api/spec"| BE["FastAPI Stateless Service"]
    FE -->|"POST /api/code"| BE
    FE -->|"POST /api/repair"| BE
    FE -->|"POST /api/runs/save (HMAC signed)"| BE
    FE -->|"GET /api/cache/{key}"| DEMO["/demo_cache JSON"]
    BE -->|"Interactions API (PDF + JSON Schema)"| GEM["Gemini (gemini-4-neon / gemini-4-hydrogen)"]
    BE -->|"Run Cache & Daily Spend Guard"| GCS["GCS Bucket / Local dev_cache"]
    FE -->|"postMessage (load, set_params, run_claim, seed=42)"| SB["Sandboxed Iframe (CSP: default-src 'none')"]
    SB -->|"metrics, claim_result, budget, error"| FE
    FE -->|"Numeric Claim Checks (pass/fail)"| UI["Claims + Show Me + Repair Log"]
```

---

## What Gemini Does (and What Each Run Costs)

Every Gemini call uses the `google-genai` Python SDK **Interactions API** (`client.interactions.create`) with structured JSON outputs (`response_format`), automatic fallback from `gemini-4-neon` to `gemini-4-hydrogen` on tier/permission errors, and token usage/cost tracing from `interaction.usage` (Neon: \$3.00/1M input, \$15.00/1M output+thought; Hydrogen: \$1.50/1M input, \$7.50/1M output+thought).

1. **Spec + Simulatability Gate (`/api/spec`)**: Reads the PDF inline via `document` input and outputs a structured `PaperSpec` (`gate`, `state_variables`, `parameters`, `update_rules`, `metrics`, and 2–4 testable `claims` with `paper_ref`). Rejects papers whose effects only emerge at large GPU scale (e.g., GPT-3 `2005.14165`) and suggests the closest toy mechanism instead.
2. **Simulation Synthesis (`/api/code`)**: Generates a self-contained Canvas 2D simulation (`createSim(params, rand)` and `render(ctx, width, height, state)`) under a strict browser compute budget (`<=10,000` state numbers, `<2 ms/step`, `<=2,000` steps, synthetic data only, no ML libraries).
3. **Self-Repair (`/api/repair`)**: Receives exact runtime errors, compute-budget violations, or failing claim measurements vs. expected thresholds and emits a repaired full simulation (hard-capped at 2 rounds).

### Observed `gemini-4-neon` Run Costs & Verification (Live Cloud Run)

| Paper | Spec Time / Cost | Code Time / Cost | Total Cost | Claims (`seed=42`) | Repairs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Adam** (`1412.6980`) | `59.7 s` / `$0.189` | `112.1 s` / `$0.243` | **$0.43** (`0.432`) | **4/4 pass** | 0 |
| **Cyclical LR** (`1506.01186`) | `79.5 s` / `$0.198` | `125.5 s` / `$0.264` | **$0.46** (`0.462`) | **4/4 pass** | 0 |
| **Nucleus Sampling** (`1904.09751`) | `70.0 s` / `$0.203` | `68.8 s` / `$0.159` | **$0.36** (`0.361`) | **4/4 pass** | 0 |
| **GPT-3 Gate Demo** (`2005.14165`) | `17.9 s` / `$0.357` | *stopped at Gate 3* | **$0.36** (`0.357`) | Gate rejected (`simulatable=false`) | — |
| **Cached Reload (any above)** | `0 ms` / `$0.00` | `0 ms` / `$0.00` | **$0.00** | **Re-verified live in browser** | 0 |

### `MODEL_CODE` Benchmark: `gemini-4-neon` vs `gemini-4-hydrogen` (Cyclical LR `1506.01186`)

| `MODEL_CODE` | Code-Gen Time | Code-Gen Cost | First-Pass Claims | Max Step Time |
| :--- | :--- | :--- | :--- | :--- |
| `gemini-4-neon` | `125.5 s` | `$0.264` | **4/4 pass** | `0.02 ms/step` |
| `gemini-4-hydrogen` | `29.9 s` (4.2x faster) | `$0.059` (4.4x cheaper) | **3/4 pass** (`C4` needed repair) | `0.0028 ms/step` |

---

## The Hard Part and How We Checked It

1. **Claim-Verification Harness ([static/verifier.js](static/verifier.js))**:
   - Evaluates 6 deterministic checks over the headless metric series `s` returned by `run_claim` (`seed=42`, max `2,000` steps, 3 s wall-clock timeout):
     - `gt` / `lt`: final value `s[last]` vs. threshold
     - `between`: final value `s[last]` within `[a, b]`
     - `increases` / `decreases`: mean of last 20% of `s` vs. mean of first 20%
     - `converges`: `(max - min)` over last 20% of `s` `< 5%` of `(max - min)` over all of `s`
     - `NaN` / `Infinity`: fails immediately, except divergence claims (`op: "gt"` with threshold `>= 10`), where `+Infinity` passes.
2. **Seeded Determinism (`mulberry32`)**:
   - The iframe provides `mulberry32(seed)` as `rand` and generated code is forbidden from calling `Math.random()`. Verification, **"Show me"** buttons, and **Reset** all use `seed=42` so what you watch on stage matches what passed verification.
3. **Compute Budget & Self-Repair Loop**:
   - On load, the iframe benchmarks 20 steps and counts numbers in `getState()` (`<=10,000` numbers, `<2 ms/step`). Budget violations, runtime errors, or failing claim measurements trigger up to 2 Gemini repair rounds (`POST /api/repair`), logged in the UI and shown honestly as ❌ if still failing after 2 rounds.

---

## Security & Cost Controls

- **Sandboxed Execution**: The parent page **never** calls `eval`, `new Function`, or script injection on generated code. All generated JS runs solely inside `<iframe sandbox="allow-scripts">` with CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'` (zero network access).
- **HMAC-Signed Cache Writes (`/api/runs/save`)**: `/api/spec`, `/api/code`, and `/api/repair` sign outputs using `HMAC-SHA256(sha256("p2p-run-sign:" + GEMINI_API_KEY), ...)`. `/api/runs/save` rejects mismatched `spec_sig` or `code_sig` with `403`, and recomputes `total_cost_usd` strictly from verified trace signatures rather than trusting client fields.
- **Zero-Trust Cache Replay**: Loading a cached run from GCS or `/demo_cache` displays `"loaded from cache · $0.00"` and **always** re-runs all claim checks headlessly in the sandbox (`"re-verified now"`), never trusting stored pass/fail flags.
- **Spend & Abuse Guards**:
  - Server-side daily spend counter (`meta/spend-YYYY-MM-DD.json` in GCS) enforces `DAILY_SPEND_CAP_USD` (default `$8`), blocking fresh Gemini calls (`429`) while keeping all cached papers working.
  - Fresh runs are rate-limited to `6` per IP per hour and duplicate `/api/spec` calls for the same paper have a `60 s` cooldown unless `force=1` (`Regenerate`) is passed.

---

## Related Work

- **PaperVoyager** (`arXiv:2603.22999`) builds interactive web apps from research papers as a research system; **Paper2Sim** checks a single claim with a Python simulation; **Paper2Code** generates full code repositories.
- **Paper-to-Playground (ours)**: multi-claim numeric checks with seeded determinism (`mulberry32(42)`), an automatic self-repair loop (max 2 rounds), an honesty gate that refuses non-simulatable papers, a toy-scale browser compute budget (`<=10k` state numbers, `<2 ms/step`, `<=2,000` steps), and HMAC-signed, re-verified caching.

---

## Run Locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
# Add your GEMINI_API_KEY in .env (gitignored).
# Set MODEL_SPEC=gemini-4-hydrogen and MODEL_CODE=gemini-4-hydrogen for fast cheap local dev.

uvicorn app.main:app --reload --port 8080
```

- Open `http://127.0.0.1:8080`
- Instant zero-Gemini fixture mode: `http://127.0.0.1:8080/?fixture=adam`

## Deploy to Google Cloud Run

```bash
gcloud config set project gdp-event-gqoa6u
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com

# Create private GCS bucket for completed-run cache & spend counter
gcloud storage buckets create gs://paper-playground-runs-405714418567 \
  --project=gdp-event-gqoa6u \
  --location=asia-southeast1 \
  --uniform-bucket-level-access \
  --public-access-prevention

gcloud storage buckets add-iam-policy-binding gs://paper-playground-runs-405714418567 \
  --project=gdp-event-gqoa6u \
  --member="serviceAccount:405714418567-compute@developer.gserviceaccount.com" \
  --role="roles/storage.objectAdmin"

gcloud run deploy paper-playground \
  --project gdp-event-gqoa6u \
  --source . \
  --region asia-southeast1 \
  --timeout=300 \
  --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest \
  --set-env-vars CACHE_BACKEND=gcs,RUN_CACHE_BUCKET=paper-playground-runs-405714418567,DAILY_SPEND_CAP_USD=8
```

## License
Apache License 2.0 — see [LICENSE](LICENSE).
