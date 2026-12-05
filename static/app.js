/* Paper-to-Playground frontend controller (M3: Claims Verification, /api/repair loop, Run Cache, Regenerate & My Papers). */

(function () {
  "use strict";

  const MY_PAPERS_KEY = "paper_playground_my_papers_v1";

  const healthBadge = document.getElementById("health-badge");
  const arxivInput = document.getElementById("arxiv-input");
  const pdfInput = document.getElementById("pdf-input");
  const pdfDropZone = document.getElementById("pdf-drop-zone");
  const pdfLabel = document.getElementById("pdf-label");
  const runBtn = document.getElementById("run-btn");
  const regenerateBtn = document.getElementById("regenerate-btn");
  const statusBanner = document.getElementById("status-banner");
  const exampleButtons = document.querySelectorAll(".example-btn");
  const myPapersRow = document.getElementById("my-papers-row");

  const paperTitleEl = document.getElementById("paper-title");
  const mechanismEl = document.getElementById("one-line-mechanism");
  const paramsListEl = document.getElementById("params-list");
  const rulesListEl = document.getElementById("rules-list");
  const claimsListEl = document.getElementById("claims-list");
  const repairLogEl = document.getElementById("repair-log");
  const slidersListEl = document.getElementById("sliders-list");
  const canvasStageEl = document.getElementById("canvas-stage");
  const seedIndicatorEl = document.getElementById("seed-indicator");

  const playBtn = document.getElementById("play-btn");
  const pauseBtn = document.getElementById("pause-btn");
  const resetBtn = document.getElementById("reset-btn");
  const speedSelect = document.getElementById("speed-select");
  const newSeedBtn = document.getElementById("new-seed-btn");

  const state = {
    spec: null,
    code: null,
    specSig: null,
    codeSig: null,
    paperKey: null,
    arxivUrl: "",
    model: null,
    params: {},
    seed: 42,
    playing: false,
    droppedFile: null,
    busy: false,
    sliderRefs: {},
    verification: [],
    repairLog: [],
    lastBudget: null,
  };

  function showBanner(message, isError = false) {
    statusBanner.textContent = message;
    statusBanner.classList.remove("hidden", "error");
    if (isError) statusBanner.classList.add("error");
  }

  function hideBanner() {
    statusBanner.classList.add("hidden");
    statusBanner.classList.remove("error");
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  const MATH_GREEK = {
    alpha: "α",
    beta: "β",
    gamma: "γ",
    delta: "δ",
    epsilon: "ε",
    eta: "η",
    theta: "θ",
    lambda: "λ",
    mu: "μ",
    sigma: "σ",
    tau: "τ",
    pi: "π",
  };

  function readBalanced(str, startIdx, openCh, closeCh) {
    if (str[startIdx] !== openCh) return null;
    let depth = 0;
    for (let i = startIdx; i < str.length; i++) {
      if (str[i] === openCh) depth += 1;
      else if (str[i] === closeCh) {
        depth -= 1;
        if (depth === 0) {
          return { content: str.slice(startIdx + 1, i), endIdx: i + 1 };
        }
      }
    }
    return null;
  }

  function appendMathSup(parent, innerText) {
    const sup = document.createElement("sup");
    sup.appendChild(formatMathInline(innerText));
    parent.appendChild(sup);
  }

  function appendMathSub(parent, innerText) {
    const sub = document.createElement("sub");
    sub.appendChild(formatMathInline(innerText));
    parent.appendChild(sub);
  }

  function formatMathInline(rawStmt) {
    const frag = document.createDocumentFragment();
    const s = String(rawStmt)
      .replace(/\|\|([^|]+)\|\|/g, "‖$1‖")
      .replace(/\bsqrt\(/g, "√(")
      .replace(/<=/g, "≤")
      .replace(/>=/g, "≥")
      .replace(/!=/g, "≠")
      .replace(/->/g, "→")
      .replace(/@/g, "·")
      .replace(/ \* /g, " · ")
      .replace(/\s*\^\s*/g, "^");

    let textBuf = "";
    const flushText = () => {
      if (textBuf) {
        frag.appendChild(document.createTextNode(textBuf));
        textBuf = "";
      }
    };

    let i = 0;
    while (i < s.length) {
      const ch = s[i];

      // Superscripts: ^{...}, ^(...), or ^token
      if (ch === "^") {
        if (s[i + 1] === "{") {
          const blk = readBalanced(s, i + 1, "{", "}");
          if (blk) {
            flushText();
            appendMathSup(frag, blk.content);
            i = blk.endIdx;
            continue;
          }
        } else if (s[i + 1] === "(") {
          const blk = readBalanced(s, i + 1, "(", ")");
          if (blk) {
            flushText();
            appendMathSup(frag, blk.content);
            i = blk.endIdx;
            continue;
          }
        } else {
          const tokMatch = s.slice(i + 1).match(/^-?[A-Za-z0-9_]+/);
          if (tokMatch) {
            flushText();
            appendMathSup(frag, tokMatch[0]);
            i += 1 + tokMatch[0].length;
            continue;
          }
        }
        textBuf += ch;
        i += 1;
        continue;
      }

      // Identifiers (with optional single-letter / Greek subscripts, plus sum_{...}/sum_m)
      if (/[A-Za-z]/.test(ch)) {
        const idMatch = s.slice(i).match(/^[A-Za-z][A-Za-z0-9_]*/);
        const ident = idMatch ? idMatch[0] : ch;
        const nextIdx = i + ident.length;

        // Check sum_{...} or sum_<token>
        if (ident === "sum_" && s[nextIdx] === "{") {
          const blk = readBalanced(s, nextIdx, "{", "}");
          if (blk) {
            flushText();
            frag.appendChild(document.createTextNode("Σ"));
            appendMathSub(frag, blk.content);
            i = blk.endIdx;
            continue;
          }
        }
        if (ident.startsWith("sum_") && ident.length > 4) {
          flushText();
          frag.appendChild(document.createTextNode("Σ"));
          appendMathSub(frag, ident.slice(4));
          i = nextIdx;
          continue;
        }

        const uIdx = ident.indexOf("_");
        if (uIdx !== -1) {
          const base = ident.slice(0, uIdx);
          const rest = ident.slice(uIdx + 1);
          const greekBase = Object.prototype.hasOwnProperty.call(MATH_GREEK, base)
            ? MATH_GREEK[base]
            : null;
          const eligibleBase = base.length === 1 || greekBase !== null;

          if (eligibleBase && rest === "" && s[nextIdx] === "{") {
            const blk = readBalanced(s, nextIdx, "{", "}");
            if (blk) {
              flushText();
              frag.appendChild(document.createTextNode(greekBase || base));
              appendMathSub(frag, blk.content);
              i = blk.endIdx;
              continue;
            }
          } else if (eligibleBase && rest !== "") {
            flushText();
            frag.appendChild(document.createTextNode(greekBase || base));
            appendMathSub(frag, rest);
            i = nextIdx;
            continue;
          }
          // Multi-letter non-Greek identifier (e.g. learning_rate, scale_exp, dZ_ij) stays intact
          textBuf += ident;
          i = nextIdx;
          continue;
        }

        if (Object.prototype.hasOwnProperty.call(MATH_GREEK, ident)) {
          textBuf += MATH_GREEK[ident];
        } else {
          textBuf += ident;
        }
        i = nextIdx;
        continue;
      }

      // Closing delimiter subscript, e.g. ||Y - Y_target||_F^2 -> ‖...‖_F^2
      if ((ch === "‖" || ch === ")" || ch === "]") && s[i + 1] === "_") {
        if (s[i + 2] === "{") {
          const blk = readBalanced(s, i + 2, "{", "}");
          if (blk) {
            textBuf += ch;
            flushText();
            appendMathSub(frag, blk.content);
            i = blk.endIdx;
            continue;
          }
        } else {
          const tokMatch = s.slice(i + 2).match(/^[A-Za-z0-9]+/);
          if (tokMatch) {
            textBuf += ch;
            flushText();
            appendMathSub(frag, tokMatch[0]);
            i += 2 + tokMatch[0].length;
            continue;
          }
        }
      }

      textBuf += ch;
      i += 1;
    }

    flushText();
    return frag;
  }

  function formatPseudoMath(rawText) {
    const outer = document.createDocumentFragment();
    try {
      const parts = String(rawText || "")
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      if (!parts.length) {
        outer.appendChild(document.createTextNode(String(rawText || "")));
        return outer;
      }
      parts.forEach((stmt) => {
        const lineDiv = document.createElement("div");
        lineDiv.className = "rule-line";
        lineDiv.appendChild(formatMathInline(stmt));
        outer.appendChild(lineDiv);
      });
      return outer;
    } catch (_err) {
      const fallback = document.createDocumentFragment();
      fallback.appendChild(document.createTextNode(String(rawText || "")));
      return fallback;
    }
  }

  function elWithText(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatCheck(check) {
    if (!check) return "";
    if (check.op === "between" && Array.isArray(check.value)) {
      return `between [${check.value[0]}, ${check.value[1]}]`;
    }
    if ((check.op === "gt" || check.op === "lt") && check.value !== null && check.value !== undefined) {
      return `${check.op} ${check.value}`;
    }
    return check.op;
  }

  function setControlsEnabled(enabled) {
    playBtn.disabled = !enabled;
    pauseBtn.disabled = !enabled;
    resetBtn.disabled = !enabled;
    speedSelect.disabled = !enabled;
    newSeedBtn.disabled = !enabled;
  }

  function setPlayingUI(isPlaying) {
    state.playing = isPlaying;
    playBtn.classList.toggle("is-active", isPlaying);
    pauseBtn.classList.toggle("is-active", !isPlaying && !pauseBtn.disabled);
  }

  function updateSeedLabel(seed) {
    state.seed = seed;
    seedIndicatorEl.textContent = `Seed: ${seed}`;
  }

  // -------------------------------------------------------------------------
  // localStorage "My papers" shelf (lists runs; server cache does reuse)
  // -------------------------------------------------------------------------
  function loadMyPapersList() {
    try {
      const raw = window.localStorage.getItem(MY_PAPERS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }

  function saveToMyPapers(entry) {
    if (!entry || !entry.arxiv_url) return;
    const list = loadMyPapersList().filter((x) => x.paper_key !== entry.paper_key);
    list.unshift(entry);
    try {
      window.localStorage.setItem(MY_PAPERS_KEY, JSON.stringify(list.slice(0, 10)));
    } catch (_err) {
      // Ignore storage quota errors
    }
    renderMyPapersShelf();
  }

  function renderMyPapersShelf() {
    if (!myPapersRow) return;
    const list = loadMyPapersList();
    clearEl(myPapersRow);
    if (!list.length) {
      myPapersRow.classList.add("hidden");
      return;
    }
    myPapersRow.classList.remove("hidden");
    myPapersRow.appendChild(elWithText("span", "examples-label", "My papers:"));
    list.forEach((item) => {
      const shortTitle = (item.title || item.paper_key).slice(0, 32);
      const score = item.total ? ` (${item.passed}/${item.total} ✅)` : "";
      const btn = elWithText("button", "btn btn-chip", `${shortTitle}${score}`);
      btn.type = "button";
      btn.title = `${item.title || item.paper_key} — ${item.arxiv_url}`;
      btn.addEventListener("click", () => {
        arxivInput.value = item.arxiv_url;
        state.droppedFile = null;
        pdfInput.value = "";
        pdfLabel.textContent = "Drop or choose PDF";
        runPipeline(item.arxiv_url, { force: false });
      });
      myPapersRow.appendChild(btn);
    });
  }

  function resetStagePlaceholder(titleText, bodyText) {
    clearEl(canvasStageEl);
    const wrap = elWithText("div", "stage-placeholder");
    wrap.appendChild(elWithText("div", "placeholder-title", titleText));
    wrap.appendChild(elWithText("p", "", bodyText));
    canvasStageEl.appendChild(wrap);
  }

  function resetSpecPanels(titleText, bodyText, emptyMsg = "Not applicable — stopped at simulatability gate.") {
    paperTitleEl.textContent = titleText;
    paperTitleEl.classList.remove("muted");
    mechanismEl.textContent = bodyText;
    mechanismEl.classList.remove("muted");
    clearEl(paramsListEl);
    paramsListEl.classList.add("empty-state");
    paramsListEl.textContent = emptyMsg;
    clearEl(rulesListEl);
    rulesListEl.classList.add("empty-state");
    rulesListEl.textContent = emptyMsg;
    clearEl(claimsListEl);
    claimsListEl.classList.add("empty-state");
    claimsListEl.textContent = emptyMsg;
    clearEl(slidersListEl);
    slidersListEl.classList.add("empty-state");
    slidersListEl.textContent = emptyMsg;
    state.sliderRefs = {};
  }

  function resetWorkspaceForNewRun(titleText = "Loading paper...", bodyText = "Preparing paper specification and simulation...") {
    window.SandboxHost.pause();
    setControlsEnabled(false);
    setPlayingUI(false);
    updateSeedLabel(42);
    speedSelect.value = "1";
    window.SandboxHost.setSpeed(1);
    window.MetricsChart.setTargetStep(null);
    window.MetricsChart.setMetricsList([]);

    state.spec = null;
    state.code = null;
    state.specSig = null;
    state.codeSig = null;
    state.model = null;
    state.params = {};
    state.sliderRefs = {};
    state.verification = [];
    state.repairLog = [];
    state.lastBudget = null;

    resetSpecPanels(titleText, bodyText, "Waiting for current run...");
    renderRepairLog([]);
    resetStagePlaceholder(
      "Sandboxed Simulation Canvas",
      "Generated simulation code executes inside a CSP-locked <iframe sandbox=\"allow-scripts\"> via postMessage."
    );
  }

  function getCurrentArxivId() {
    if (state.paperKey && state.paperKey.startsWith("arxiv-")) {
      return state.paperKey.slice(6).replace(/_/g, "/").replace(/v\d+$/i, "");
    }
    const url = state.arxivUrl || "";
    const m = url.match(/arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5})/i);
    if (m) return m[1];
    const mOld = url.match(/arxiv\.org\/(?:abs|pdf|html)\/([a-z\-]+(?:\.[A-Z]{2})?\/[0-9]{7})/i);
    return mOld ? mOld[1] : "";
  }

  function createPaperRefEl(refText) {
    const label = refText || "p.1";
    const arxivId = getCurrentArxivId();
    const pageMatch = String(label).match(/(?:^|[\s,(§;])p\.?\s*(\d+)/i) || String(label).match(/\bp(\d+)\b/i);
    if (arxivId && pageMatch) {
      const pageNum = pageMatch[1];
      const a = document.createElement("a");
      a.className = "paper-ref paper-ref-link";
      a.textContent = label;
      a.href = `https://arxiv.org/pdf/${arxivId}#page=${pageNum}`;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = `Open arXiv:${arxivId} PDF at page ${pageNum}`;
      return a;
    }
    return elWithText("span", "paper-ref", label);
  }

  function getSpecDefaults(spec) {
    const defaults = {};
    ((spec && spec.parameters) || []).forEach((p) => {
      defaults[p.name] = Number(p.default);
    });
    return defaults;
  }

  function applyParamsToUI(newParams) {
    if (!state.spec) return;
    (state.spec.parameters || []).forEach((p) => {
      const val = newParams[p.name] !== undefined ? Number(newParams[p.name]) : Number(p.default);
      state.params[p.name] = val;
      const ref = state.sliderRefs[p.name];
      if (ref) {
        if (Number.isFinite(val)) {
          const curMin = Number(ref.input.min);
          const curMax = Number(ref.input.max);
          if (Number.isFinite(curMin) && val < curMin) ref.input.min = String(val);
          if (Number.isFinite(curMax) && val > curMax) ref.input.max = String(val);
        }
        ref.input.value = String(val);
        ref.valBadge.textContent = String(val);
      }
    });
  }

  function showClaimInSandbox(claim) {
    if (!state.spec || !state.code) return;
    const merged = getSpecDefaults(state.spec);
    Object.entries(claim.test?.param_overrides || {}).forEach(([k, v]) => {
      merged[k] = Number(v);
    });
    const targetSteps = Math.min(Math.max(1, Number(claim.test?.steps || 100)), 2000);
    applyParamsToUI(merged);
    updateSeedLabel(42);
    window.MetricsChart.setTargetStep(targetSteps);
    window.MetricsChart.clear();
    window.SandboxHost.reset(state.params, 42, targetSteps);
    window.SandboxHost.play();
    setPlayingUI(true);
    showBanner(`Showing ${claim.id} (${claim.paper_ref}) with seed 42 (pauses at step ${targetSteps}).`);
  }

  function renderClaims(claims, verificationResults = null) {
    clearEl(claimsListEl);
    if (!claims || !claims.length) {
      claimsListEl.classList.add("empty-state");
      claimsListEl.textContent = "No claims to verify.";
      return;
    }
    claimsListEl.classList.remove("empty-state");

    const byId = new Map();
    (verificationResults || []).forEach((r) => byId.set(r.claim_id, r));

    (claims || []).forEach((c) => {
      const res = byId.get(c.id);
      const cls = res ? (res.passed ? "claim-item claim-pass" : "claim-item claim-fail") : "claim-item";
      const card = elWithText("div", cls);

      const top = elWithText("div", "item-top");
      const badgeIcon = res ? (res.passed ? "✅ " : "❌ ") : "";
      top.appendChild(elWithText("span", "item-title", `${badgeIcon}${c.id}: ${c.statement}`));
      top.appendChild(createPaperRefEl(c.paper_ref || "p.1"));
      card.appendChild(top);

      const overridesStr = Object.entries(c.test?.param_overrides || {})
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      const checkLine = elWithText("div", "claim-check-line");
      checkLine.appendChild(
        elWithText(
          "span",
          "",
          `${c.test?.metric} · ${formatCheck(c.test?.check)} · ${c.test?.steps} steps` +
            (overridesStr ? ` (${overridesStr})` : "")
        )
      );
      card.appendChild(checkLine);

      const actions = elWithText("div", "claim-actions");
      if (res) {
        actions.appendChild(
          elWithText("span", "claim-measured", `${res.summary} (${c.paper_ref})`)
        );
      } else {
        actions.appendChild(elWithText("span", "badge-muted", "Pending verification"));
      }

      const showBtn = elWithText("button", "btn show-me-btn", "Show me");
      showBtn.type = "button";
      showBtn.disabled = !state.code;
      showBtn.addEventListener("click", () => showClaimInSandbox(c));
      actions.appendChild(showBtn);

      card.appendChild(actions);
      claimsListEl.appendChild(card);
    });
  }

  function renderRepairLog(entries) {
    clearEl(repairLogEl);
    if (!entries || !entries.length) {
      repairLogEl.classList.add("empty-state");
      repairLogEl.textContent = "No repair rounds needed.";
      return;
    }
    repairLogEl.classList.remove("empty-state");
    entries.forEach((item) => {
      const box = elWithText("div", item.resolved ? "repair-entry repair-ok" : "repair-entry");
      const head = elWithText("div", "repair-entry-head");
      head.appendChild(elWithText("span", "", item.title || `Round ${item.round}`));
      head.appendChild(elWithText("span", "", item.meta || ""));
      box.appendChild(head);
      box.appendChild(elWithText("div", "", item.detail || ""));
      repairLogEl.appendChild(box);
    });
  }

  function renderSpec(spec) {
    state.spec = spec;
    state.params = {};
    state.sliderRefs = {};

    paperTitleEl.textContent = spec.title || "Untitled Paper";
    paperTitleEl.classList.remove("muted");
    mechanismEl.textContent = spec.one_line_mechanism || "";
    mechanismEl.classList.remove("muted");

    clearEl(paramsListEl);
    paramsListEl.classList.remove("empty-state");
    (spec.parameters || []).forEach((p) => {
      state.params[p.name] = p.default;
      const card = elWithText("div", "param-item");
      const top = elWithText("div", "item-top");
      top.appendChild(elWithText("span", "item-title", `${p.symbol} (${p.name}) = ${p.default}`));
      top.appendChild(createPaperRefEl(p.paper_ref || "p.1"));
      card.appendChild(top);
      card.appendChild(elWithText("div", "item-meta", `${p.meaning} · range [${p.min}, ${p.max}]`));
      paramsListEl.appendChild(card);
    });

    clearEl(rulesListEl);
    rulesListEl.classList.remove("empty-state");
    (spec.update_rules || []).forEach((r) => {
      const card = elWithText("div", "rule-item");
      const top = elWithText("div", "item-top");
      top.appendChild(elWithText("span", "item-title", r.description));
      top.appendChild(createPaperRefEl(r.paper_ref || "p.1"));
      card.appendChild(top);
      if (r.pseudo_code) {
        const codeBox = document.createElement("div");
        codeBox.className = "rule-code";
        codeBox.title = r.pseudo_code;
        codeBox.appendChild(formatPseudoMath(r.pseudo_code));
        card.appendChild(codeBox);
      }
      rulesListEl.appendChild(card);
    });

    renderClaims(spec.claims || [], null);

    clearEl(slidersListEl);
    slidersListEl.classList.remove("empty-state");
    (spec.parameters || []).forEach((p) => {
      const ovVals = [];
      (spec.claims || []).forEach((c) => {
        const ov = c.test?.param_overrides;
        if (ov && ov[p.name] !== undefined && Number.isFinite(Number(ov[p.name]))) {
          ovVals.push(Number(ov[p.name]));
        }
      });
      const effMin = ovVals.length ? Math.min(Number(p.min), ...ovVals) : Number(p.min);
      const effMax = ovVals.length ? Math.max(Number(p.max), ...ovVals) : Number(p.max);
      const stepNum = Number(p.step);
      const needsAnyStep =
        !Number.isFinite(stepNum) ||
        stepNum <= 0 ||
        ovVals.some((v) => {
          const ratio = (v - effMin) / stepNum;
          return Math.abs(ratio - Math.round(ratio)) > 1e-6;
        });

      const row = elWithText("div", "slider-row");
      row.title = `${p.meaning} (${p.paper_ref})`;

      const head = elWithText("div", "slider-head");
      head.appendChild(elWithText("label", "slider-label", `${p.symbol} · ${p.name}`));
      const valBadge = elWithText("span", "slider-val", String(p.default));
      head.appendChild(valBadge);
      row.appendChild(head);

      const input = document.createElement("input");
      input.type = "range";
      input.className = "slider-input";
      input.min = String(effMin);
      input.max = String(effMax);
      input.step = needsAnyStep ? "any" : String(p.step);
      input.value = String(p.default);
      input.addEventListener("input", () => {
        const val = Number(input.value);
        state.params[p.name] = val;
        valBadge.textContent = String(val);
        window.MetricsChart.setTargetStep(null);
        window.MetricsChart.clear();
        if (state.code) {
          window.SandboxHost.setParams(state.params);
        }
      });
      row.appendChild(input);

      const bounds = elWithText("div", "slider-bounds");
      bounds.appendChild(elWithText("span", "", String(effMin)));
      bounds.appendChild(elWithText("span", "", p.paper_ref || ""));
      bounds.appendChild(elWithText("span", "", String(effMax)));
      row.appendChild(bounds);

      slidersListEl.appendChild(row);
      state.sliderRefs[p.name] = { input, valBadge };
    });

    window.MetricsChart.setMetricsList(spec.metrics || []);
  }

  function loadIntoSandbox(code, spec, autoPlay = true) {
    const pipe = window.PipelineDiagram;
    const baseParams = getSpecDefaults(spec);
    pipe.setNode("sandbox", {
      state: "running",
      caption: "loading & checking budget...",
      input: { seed: 42, params: baseParams, code_lines: code.split("\n").length },
      output: null,
    });

    window.MetricsChart.setTargetStep(null);
    window.MetricsChart.clear();
    updateSeedLabel(42);

    return new Promise((resolve) => {
      let settled = false;
      window.SandboxHost.mountAndLoad(
        canvasStageEl,
        { code, params: state.params, base_params: baseParams, seed: 42 },
        {
          onReady: (budget) => {
            if (settled) return;
            settled = true;
            state.lastBudget = budget;
            if (budget && budget.ok) {
              pipe.setNode("sandbox", {
                state: "done",
                caption: `ok · ${budget.avgStepMs.toFixed(2)} ms/step · ${budget.stateNumbers} nums`,
                output: budget,
              });
              setControlsEnabled(true);
              window.SandboxHost.setSpeed(Number(speedSelect.value || 1));
              if (autoPlay) {
                window.SandboxHost.play();
                setPlayingUI(true);
              }
              resolve({ ok: true, budget });
            } else {
              const reason = budget?.tooSlow
                ? `too slow (${budget.avgStepMs.toFixed(2)} ms/step >= 2 ms)`
                : `state ${budget?.stateNumbers} > 10k nums`;
              pipe.setNode("sandbox", {
                state: "failed",
                caption: `budget fail: ${reason}`,
                output: budget,
              });
              setControlsEnabled(false);
              setPlayingUI(false);
              resolve({
                ok: false,
                budget,
                error: { code: budget?.tooSlow ? "too_slow" : "state_too_large", message: reason },
              });
            }
          },
          onMetrics: (msg) => {
            window.MetricsChart.push(msg.step, msg.values);
          },
          onPausedAtStep: (step) => {
            setPlayingUI(false);
            showBanner(`Paused at claim step t=${step} (seed 42). Press Play to continue.`);
          },
          onError: (err) => {
            const msg = err?.message || "Sandbox runtime error";
            pipe.setNode("sandbox", {
              state: "failed",
              caption: `${err?.code === "too_slow" ? "too slow" : "error"}: ${msg.slice(0, 34)}`,
              output: err,
            });
            setPlayingUI(false);
            if (!settled) {
              settled = true;
              resolve({ ok: false, error: err });
            } else {
              showBanner(`Simulation error: ${msg}`, true);
            }
          },
        }
      );
    });
  }

  async function verifyAllClaimsHeadless(spec, options = {}) {
    const labelPrefix = options.labelPrefix || "";
    const pipe = window.PipelineDiagram;
    const claims = spec.claims || [];
    if (!claims.length) {
      pipe.setNode("verify", {
        state: "skipped",
        caption: labelPrefix ? `${labelPrefix} · no claims to verify` : "no claims to verify",
        input: [],
        output: [],
      });
      state.verification = [];
      renderClaims([], []);
      return { allPass: true, noClaims: true, passedCount: 0, total: 0, results: [], anyTooSlow: false };
    }

    const baseParams = getSpecDefaults(spec);
    pipe.setNode("verify", {
      state: "running",
      caption: labelPrefix
        ? `${labelPrefix} · running ${claims.length} claims...`
        : `running ${claims.length} claims (seed 42)...`,
      input: claims.map((c) => ({ id: c.id, metric: c.test.metric, check: c.test.check, steps: c.test.steps })),
      output: null,
    });

    const results = [];
    for (const claim of claims) {
      const raw = await window.SandboxHost.runClaim(claim.id, claim.test, 42, baseParams);
      const evalRes = window.ClaimVerifier.evaluateClaim(claim, raw);
      results.push(evalRes);
    }

    const passedCount = results.filter((r) => r.passed).length;
    const anyTooSlow = results.some((r) => r.tooSlow);
    const allPass = passedCount === results.length && !anyTooSlow;

    const firstFail = results.find((r) => !r.passed || r.tooSlow);
    const baseCaption = allPass
      ? `${passedCount}/${results.length} claims pass`
      : firstFail
      ? `${firstFail.claim_id} failed: ${firstFail.summary.slice(0, 34)}`
      : `${passedCount}/${results.length} claims pass`;
    const caption = labelPrefix ? `${labelPrefix} · ${baseCaption}` : baseCaption;

    pipe.setNode("verify", {
      state: allPass ? "done" : "failed",
      caption,
      output: results,
    });

    state.verification = results;
    renderClaims(claims, results);
    return { allPass, passedCount, total: results.length, results, anyTooSlow };
  }

  async function runVerificationAndRepairLoop(spec, initialCode) {
    const pipe = window.PipelineDiagram;
    let currentCode = initialCode;
    let currentCodeSig = state.codeSig || "";
    let round = 0;
    let repairCostTotal = 0;
    let best = null;
    const signedRepairTraces = [];
    state.repairLog = [];
    renderRepairLog([]);

    while (true) {
      state.code = currentCode;
      state.codeSig = currentCodeSig;
      if (round > 0) {
        applyParamsToUI(getSpecDefaults(spec));
      }
      const loadRes = await loadIntoSandbox(currentCode, spec, false);

      let failures = [];
      let verifySummary = null;

      if (!loadRes.ok) {
        failures.push({
          error: loadRes.error?.message || "Simulation load/budget failure",
          code: loadRes.error?.code || "runtime_error",
          stack: loadRes.error?.stack || "",
        });
        pipe.setNode("verify", {
          state: "failed",
          caption: "blocked by sandbox error",
          output: failures,
        });
      } else {
        verifySummary = await verifyAllClaimsHeadless(spec);
        if (!verifySummary.allPass) {
          failures = verifySummary.results
            .filter((r) => !r.passed || r.tooSlow)
            .map((r) => ({
              claim_id: r.claim_id,
              statement: r.statement,
              metric: r.metric,
              measured: r.measured,
              expected: r.expected,
              tooSlow: r.tooSlow,
            }));
        }
      }

      const roundScore = loadRes.ok ? (verifySummary ? verifySummary.passedCount : 0) : -1;
      if (!best || roundScore > best.score) {
        best = {
          score: roundScore,
          okLoad: loadRes.ok,
          code: currentCode,
          codeSig: currentCodeSig,
          budget: state.lastBudget,
          verifySummary,
          verification: (state.verification || []).slice(),
          round,
        };
      }

      if (!failures.length) {
        // Everything passed!
        const noClaims = Boolean(verifySummary && (verifySummary.noClaims || verifySummary.total === 0));
        if (round === 0) {
          pipe.setNode("repair", { state: "skipped", caption: "repair 0/2 · not needed" });
        } else {
          state.repairLog.push({
            round,
            resolved: true,
            title: `Round ${round} verified`,
            meta: noClaims ? "no claims" : "all pass",
            detail: noClaims
              ? "No claims to verify after repair."
              : `All ${verifySummary.total} claims passed after repair.`,
          });
          renderRepairLog(state.repairLog);
        }
        pipe.setNode("ready", {
          state: "done",
          caption: noClaims
            ? "ready · no claims to verify"
            : `${verifySummary.passedCount}/${verifySummary.total} claims pass`,
          input: { rounds: round },
          output: { status: "ready", verification: verifySummary.results },
        });
        window.SandboxHost.play();
        setPlayingUI(true);
        return { finalCode: currentCode, verifySummary, rounds: round };
      }

      if (round >= 2) {
        // Hard cap: max 2 repair rounds — keep the highest-scoring round (earliest on ties)
        let finalLoadOk = loadRes.ok;
        if (best && best.code !== currentCode && best.okLoad) {
          currentCode = best.code;
          currentCodeSig = best.codeSig;
          state.code = best.code;
          state.codeSig = best.codeSig;
          applyParamsToUI(getSpecDefaults(spec));
          const restoredLoad = await loadIntoSandbox(best.code, spec, false);
          finalLoadOk = restoredLoad.ok;
          verifySummary = best.verifySummary;
          state.verification = best.verification;
          state.lastBudget = best.budget || restoredLoad.budget || null;
          renderClaims(spec.claims || [], state.verification);
          const totBest = verifySummary ? verifySummary.total : (spec.claims || []).length;
          pipe.setNode("verify", {
            state: "failed",
            caption: `kept best round ${best.round} (${best.score}/${totBest} pass)`,
            output: state.verification,
          });
          state.repairLog.push({
            round,
            resolved: false,
            title: `Selected best round (${best.round})`,
            meta: `${best.score}/${totBest} pass`,
            detail: `Retained round ${best.round} simulation instead of round ${round} regression.`,
          });
          renderRepairLog(state.repairLog);
        }

        const passCnt = verifySummary ? verifySummary.passedCount : 0;
        const totCnt = verifySummary ? verifySummary.total : (spec.claims || []).length;
        pipe.setNode("ready", {
          state: "failed",
          caption: `${passCnt}/${totCnt} pass (2/2 repairs)`,
          input: { rounds: round, best_round: best ? best.round : round },
          output: { status: "partial_or_failed", failures },
        });
        if (finalLoadOk) {
          window.SandboxHost.play();
          setPlayingUI(true);
        }
        return { finalCode: currentCode, verifySummary, rounds: round };
      }

      // Repair round (1 or 2)
      round += 1;
      pipe.setRepairRound(round, 2);
      const failSummaryStr = failures
        .map((f) => (f.claim_id ? `${f.claim_id} (${f.measured}, expected ${f.expected})` : f.error))
        .join("; ");

      pipe.setNode("repair", {
        state: "running",
        caption: `repair ${round}/2 · calling Gemini...`,
        input: failures,
        output: null,
      });

      const repResp = await fetch("/api/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spec,
          code: currentCode,
          failures,
          round,
          paper_key: state.paperKey || "",
          spec_sig: state.specSig || "",
          code_sig: currentCodeSig || "",
        }),
      });
      const repPayload = await repResp.json().catch(() => ({}));
      if (!repResp.ok) {
        const detail = repPayload.detail || `HTTP ${repResp.status}`;
        pipe.setNode("repair", {
          state: "failed",
          caption: `repair ${round}/2 failed`,
          output: { error: detail },
        });
        throw new Error(`Repair round ${round} failed: ${detail}`);
      }

      currentCode = repPayload.code;
      currentCodeSig = repPayload.code_sig;
      state.codeSig = currentCodeSig;
      const repTrace = repPayload.trace || {
        stage: "repair",
        model: repPayload.model,
        fell_back: false,
        ms: repPayload.ms,
        cost_usd: 0,
      };
      signedRepairTraces.push(repTrace);
      repairCostTotal += Number(repTrace.cost_usd || 0);

      pipe.setNode("repair", {
        state: "done",
        caption: `repair ${round}/2 · ${pipe.formatDuration(repTrace.ms)} · ${pipe.formatCost(repTrace.cost_usd)}`,
        input: failures,
        output: { fix_summary: repPayload.fix_summary, code: currentCode },
        meta: { ...repTrace, total_cost_usd: repairCostTotal, signed_traces: signedRepairTraces.slice() },
      });

      state.repairLog.push({
        round,
        resolved: false,
        title: `Round ${round}: ${failSummaryStr}`,
        meta: `${pipe.shortModelName(repTrace.model)} · ${pipe.formatDuration(repTrace.ms)}`,
        detail: `Fix: ${repPayload.fix_summary}`,
      });
      renderRepairLog(state.repairLog);
    }
  }

  async function saveRunToServer(spec, finalCode, verifySummary) {
    if (!state.paperKey || !state.specSig) return;
    const isRejected = Boolean(spec.gate && spec.gate.simulatable === false);
    if (!isRejected && !state.codeSig) return;
    try {
      await fetch("/api/runs/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paper_key: state.paperKey,
          spec_sig: state.specSig,
          code_sig: isRejected ? null : state.codeSig,
          arxiv_url: state.arxivUrl || null,
          model: state.model,
          spec,
          code: isRejected ? "" : finalCode,
          verification: state.verification,
          repair_log: state.repairLog,
          trace: window.PipelineDiagram.getSnapshot(),
          budget: state.lastBudget,
          total_cost_usd: window.PipelineDiagram.getTotalCost(),
        }),
      });
      if (state.arxivUrl) {
        saveToMyPapers({
          paper_key: state.paperKey,
          arxiv_url: state.arxivUrl,
          title: spec.title,
          passed: verifySummary ? verifySummary.passedCount : 0,
          total: verifySummary ? verifySummary.total : (spec.claims || []).length,
          saved_at: new Date().toISOString(),
        });
      }
    } catch (_err) {
      // Non-fatal if cache write fails
    }
  }

  async function hydrateCachedRun(savedRun, paperKey) {
    const pipe = window.PipelineDiagram;
    const spec = savedRun.spec;
    const code = savedRun.code || "";
    state.spec = spec;
    state.code = code || null;
    state.specSig = null;
    state.codeSig = null;
    state.paperKey = paperKey;
    state.model = savedRun.model;
    // Stored verification is only a preliminary fallback display while fresh verification runs
    state.verification = savedRun.verification || [];
    state.repairLog = savedRun.repair_log || [];

    if (Array.isArray(savedRun.trace) && savedRun.trace.length) {
      const repairFailures = (savedRun.repair_log || []).filter((r) => !r.resolved);
      if (repairFailures.length) {
        const pre = savedRun.trace.filter(
          (ev) => ev.nodeId !== "verify" && ev.nodeId !== "repair" && ev.nodeId !== "ready"
        );
        const repSteps = [];
        repairFailures.forEach((rf, idx) => {
          const rNum = rf.round || idx + 1;
          repSteps.push({
            nodeId: "verify",
            repairRound: rNum,
            updates: {
              state: "failed",
              caption: (rf.title || `Round ${rNum} failed`).slice(0, 44),
            },
          });
          repSteps.push({
            nodeId: "repair",
            repairRound: rNum,
            updates: {
              state: "running",
              caption: `repair ${rNum}/2 · self-repairing`,
            },
          });
        });
        const repairFinal = savedRun.trace.find((ev) => ev.nodeId === "repair");
        const verifyFinal = savedRun.trace.find((ev) => ev.nodeId === "verify");
        const readyFinal = savedRun.trace.find((ev) => ev.nodeId === "ready");
        if (repairFinal) repSteps.push(repairFinal);
        if (verifyFinal) repSteps.push(verifyFinal);
        if (readyFinal) repSteps.push(readyFinal);
        await pipe.replayTrace([...pre, ...repSteps], 110);
      } else {
        await pipe.replayTrace(savedRun.trace, 100);
      }
    }
    pipe.setCostOverrideLabel("loaded from cache · $0.00");

    // Gate-rejected cached demo (e.g. GPT-3)
    const gate = spec.gate || { simulatable: true };
    if (gate.simulatable === false) {
      resetSpecPanels(
        spec.title || "Paper not simulatable at toy scale",
        `${gate.reason} Closest toy mechanism: ${gate.closest_toy_mechanism || "N/A"}`
      );
      resetStagePlaceholder(
        "Stopped at Toy-Scale Gate",
        gate.reason || "Paper requires large-scale compute or lacks a toy dynamical model."
      );
      setControlsEnabled(false);
      setPlayingUI(false);
      if (regenerateBtn) regenerateBtn.disabled = !state.arxivUrl;
      showBanner(`Loaded from cache · $0.00 · Gate stopped: ${gate.reason}`, true);
      return;
    }

    renderSpec(spec);
    renderClaims(spec.claims || [], state.verification);
    renderRepairLog(state.repairLog);

    const loadRes = await loadIntoSandbox(code, spec, false);
    if (regenerateBtn) {
      regenerateBtn.disabled = !state.arxivUrl;
    }

    if (!loadRes.ok) {
      pipe.setNode("verify", {
        state: "failed",
        caption: "re-verified now · sandbox error",
        output: loadRes.error || loadRes.budget,
      });
      pipe.setNode("ready", {
        state: "failed",
        caption: "cached sim failed sandbox check",
      });
      showBanner(`Cached simulation failed sandbox check: ${loadRes.error?.message || "budget exceeded"}`, true);
      return;
    }

    // Never trust stored pass/fail: re-verify all claims headlessly with seed 42 right now
    const fresh = await verifyAllClaimsHeadless(spec, { labelPrefix: "re-verified now" });
    const noClaims = Boolean(fresh.noClaims || fresh.total === 0);
    pipe.setNode("ready", {
      state: fresh.allPass ? "done" : "failed",
      caption: noClaims
        ? "ready · no claims to verify"
        : `${fresh.passedCount}/${fresh.total} claims pass (re-verified)`,
      output: fresh.results,
    });
    window.SandboxHost.play();
    setPlayingUI(true);

    if (state.arxivUrl) {
      saveToMyPapers({
        paper_key: paperKey,
        arxiv_url: state.arxivUrl,
        title: spec.title,
        passed: fresh.passedCount,
        total: fresh.total,
        saved_at: savedRun.saved_at || new Date().toISOString(),
      });
    }
    showBanner(
      noClaims
        ? "Loaded from cache · $0.00 · no claims to verify."
        : `Loaded from cache · $0.00 · re-verified now (${fresh.passedCount}/${fresh.total} claims pass).`,
      !fresh.allPass
    );
  }

  async function checkHealth() {
    try {
      const resp = await fetch("/health");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const specModel = data.models?.spec || "unknown";
      const keyStatus = data.gemini_key_configured ? "key ok" : "no API key";
      healthBadge.textContent = `Online · ${specModel} (${keyStatus})`;
      healthBadge.className = data.gemini_key_configured
        ? "status-pill status-ok"
        : "status-pill status-warn";
    } catch (err) {
      healthBadge.textContent = `Backend offline (${err.message})`;
      healthBadge.className = "status-pill status-error";
    }
  }

  async function runPipeline(overrideArxivUrl = null, options = {}) {
    if (state.busy) return;
    const force = Boolean(options.force);
    const url = (overrideArxivUrl !== null ? overrideArxivUrl : arxivInput.value).trim();
    const file = overrideArxivUrl !== null ? null : (state.droppedFile || (pdfInput.files && pdfInput.files[0]));

    if (!url && !file) {
      showBanner("Paste an arXiv URL or select a PDF first.", true);
      return;
    }

    const pipe = window.PipelineDiagram;
    const inputSource = file ? { pdf_filename: file.name, size_bytes: file.size } : { arxiv_url: url };

    state.busy = true;
    resetWorkspaceForNewRun();
    state.arxivUrl = file ? "" : url;
    state.paperKey = null;
    runBtn.disabled = true;
    if (regenerateBtn) regenerateBtn.disabled = true;
    hideBanner();

    pipe.reset();
    pipe.setNode("paper_in", {
      state: "running",
      caption: file ? `reading ${file.name}...` : "checking cache / fetching PDF...",
      input: inputSource,
      output: null,
    });

    const transitionTimer = window.setTimeout(() => {
      if (!state.busy) return;
      pipe.setNode("paper_in", {
        state: "done",
        caption: file ? file.name : url.replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, "arXiv:"),
        output: { source: file ? file.name : url },
      });
      pipe.setNode("extract_spec", {
        state: "running",
        caption: "extracting spec & claims...",
        input: inputSource,
      });
    }, 450);

    try {
      const specUrl = force ? "/api/spec?force=1" : "/api/spec";
      let specResp;
      if (file) {
        const form = new FormData();
        form.append("file", file);
        if (force) form.append("force", "1");
        specResp = await fetch(specUrl, { method: "POST", body: form });
      } else {
        specResp = await fetch(specUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ arxiv_url: url, force }),
        });
      }

      const specPayload = await specResp.json().catch(() => ({}));
      window.clearTimeout(transitionTimer);

      if (!specResp.ok) {
        const detail = specPayload.detail || `HTTP ${specResp.status}`;
        pipe.setNode("paper_in", {
          state: "done",
          caption: file ? file.name : url.replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, "arXiv:"),
        });
        pipe.setNode("extract_spec", {
          state: "failed",
          caption: detail.slice(0, 48),
          input: inputSource,
          output: { error: detail },
        });
        throw new Error(detail);
      }

      state.paperKey = specPayload.paper_key;
      state.specSig = specPayload.spec_sig;
      state.model = specPayload.model;

      // Full server-side RunCache hit!
      if (specPayload.cached_run) {
        await hydrateCachedRun(specPayload.cached_run, specPayload.paper_key);
        return;
      }

      const spec = specPayload.spec;
      const specTrace = specPayload.trace || {
        stage: "extract_spec",
        model: specPayload.model,
        fell_back: false,
        ms: specPayload.ms,
        cost_usd: 0,
      };
      const specDur = specPayload.cached ? "cached" : pipe.formatDuration(specTrace.ms);
      const specCost = pipe.formatCost(specTrace.cost_usd || 0);
      const specCaption = `${pipe.shortModelName(specTrace.model)}${specTrace.fell_back ? " (fallback)" : ""} · ${specDur} · ${specCost} · ${(spec.parameters || []).length}p, ${(spec.claims || []).length}c`;

      pipe.setNode("paper_in", {
        state: "done",
        caption: specPayload.paper_key || (file ? file.name : "arXiv PDF"),
        input: inputSource,
        output: { paper_key: specPayload.paper_key, cached: Boolean(specPayload.cached) },
      });
      pipe.setNode("extract_spec", {
        state: "done",
        caption: specCaption,
        input: inputSource,
        output: spec,
        meta: specTrace,
      });

      // Step 3: Gate check
      const gate = spec.gate || { simulatable: true, toy_plan: "", reason: "", closest_toy_mechanism: "" };
      if (gate.simulatable === false) {
        pipe.setNode("gate", {
          state: "failed",
          caption: "no · not toy-simulatable",
          input: { title: spec.title, one_line_mechanism: spec.one_line_mechanism },
          output: gate,
        });
        pipe.setNode("not_simulatable", {
          state: "done",
          caption: `closest: ${(gate.closest_toy_mechanism || "see details").slice(0, 34)}`,
          input: { reason: gate.reason },
          output: gate,
        });
        ["write_code", "sandbox", "verify", "repair", "ready"].forEach((id) => {
          pipe.setNode(id, { state: "skipped", caption: "stopped at gate" });
        });
        resetSpecPanels(
          spec.title || "Paper not simulatable at toy scale",
          `${gate.reason} Closest toy mechanism: ${gate.closest_toy_mechanism || "N/A"}`
        );
        resetStagePlaceholder(
          "Stopped at Toy-Scale Gate",
          gate.reason || "Paper requires large-scale compute or lacks a toy dynamical model."
        );
        state.verification = [];
        state.repairLog = [];
        await saveRunToServer(spec, "", null);
        if (regenerateBtn && state.arxivUrl) regenerateBtn.disabled = false;
        showBanner(`Gate stopped: ${gate.reason} Closest toy mechanism: ${gate.closest_toy_mechanism}`, true);
        return;
      }

      pipe.setNode("gate", {
        state: "done",
        caption: `toy plan: ${gate.toy_plan || "2D toy model"}`,
        input: { title: spec.title, one_line_mechanism: spec.one_line_mechanism },
        output: gate,
      });
      pipe.setNode("not_simulatable", {
        state: "skipped",
        caption: "skipped (simulatable)",
        input: gate,
        output: null,
      });

      renderSpec(spec);

      // Step 4: /api/code
      pipe.setNode("write_code", {
        state: "running",
        caption: "generating Canvas 2D JS...",
        input: spec,
        output: null,
      });

      const codeUrl = force ? "/api/code?force=1" : "/api/code";
      const codeResp = await fetch(codeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spec,
          paper_key: specPayload.paper_key,
          spec_sig: state.specSig || "",
          force,
        }),
      });
      const codePayload = await codeResp.json().catch(() => ({}));

      if (!codeResp.ok) {
        const detail = codePayload.detail || `HTTP ${codeResp.status}`;
        pipe.setNode("write_code", {
          state: "failed",
          caption: detail.slice(0, 48),
          input: spec,
          output: { error: detail },
        });
        throw new Error(detail);
      }

      const initialCode = codePayload.code;
      state.codeSig = codePayload.code_sig;
      const codeTrace = codePayload.trace || {
        stage: "write_code",
        model: codePayload.model,
        fell_back: false,
        ms: codePayload.ms,
        cost_usd: 0,
      };
      const codeDur = codePayload.cached ? "cached" : pipe.formatDuration(codeTrace.ms);
      const codeCost = pipe.formatCost(codeTrace.cost_usd || 0);
      const lineCount = initialCode.split("\n").length;

      pipe.setNode("write_code", {
        state: "done",
        caption: `${pipe.shortModelName(codeTrace.model)}${codeTrace.fell_back ? " (fallback)" : ""} · ${codeDur} · ${codeCost} · ${lineCount} lines`,
        input: spec,
        output: initialCode,
        meta: codeTrace,
      });

      // Steps 5, 6, 7 (max 2 repair rounds), 8
      const outcome = await runVerificationAndRepairLoop(spec, initialCode);
      await saveRunToServer(spec, outcome.finalCode, outcome.verifySummary);
      if (regenerateBtn && state.arxivUrl) regenerateBtn.disabled = false;

      if (outcome.verifySummary) {
        const { passedCount, total, noClaims } = outcome.verifySummary;
        const okAll = passedCount === total;
        showBanner(
          noClaims || total === 0
            ? `Verified "${spec.title}": no claims to verify (${outcome.rounds} repair round${outcome.rounds === 1 ? "" : "s"}).`
            : okAll
            ? `Verified "${spec.title}": ${passedCount}/${total} claims pass (${outcome.rounds} repair round${outcome.rounds === 1 ? "" : "s"}).`
            : `Completed with ${passedCount}/${total} claims passing after ${outcome.rounds} repair rounds.`,
          !okAll
        );
      }
    } catch (err) {
      window.clearTimeout(transitionTimer);
      resetWorkspaceForNewRun("Run Stopped", err.message);
      showBanner(`Pipeline failed: ${err.message}`, true);
    } finally {
      state.busy = false;
      runBtn.disabled = false;
      if (regenerateBtn && state.arxivUrl && state.code) regenerateBtn.disabled = false;
    }
  }

  async function loadFixture(name) {
    const pipe = window.PipelineDiagram;
    state.busy = true;
    resetWorkspaceForNewRun();
    state.arxivUrl = "";
    runBtn.disabled = true;
    if (regenerateBtn) regenerateBtn.disabled = true;
    hideBanner();
    pipe.reset();

    try {
      const resp = await fetch(`/api/fixture/${encodeURIComponent(name)}`);
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(payload.detail || `HTTP ${resp.status}`);

      const spec = payload.spec;
      const code = payload.code;
      state.code = code;
      state.paperKey = payload.paper_key || name;
      state.repairLog = [];
      renderRepairLog([]);

      pipe.setNode("paper_in", {
        state: "done",
        caption: `${state.paperKey} (fixture)`,
        input: { fixture: name },
        output: { paper_key: state.paperKey },
      });
      pipe.setNode("extract_spec", {
        state: "done",
        caption: `fixture · $0.00 · ${(spec.parameters || []).length}p, ${(spec.claims || []).length}c`,
        input: { fixture: name },
        output: spec,
        meta: { stage: "extract_spec", model: "fixture", fell_back: false, ms: 0, cost_usd: 0 },
      });
      const gate = spec.gate || { simulatable: true, toy_plan: "toy simulation" };
      pipe.setNode("gate", {
        state: "done",
        caption: `toy plan: ${gate.toy_plan || "toy simulation"}`,
        input: { title: spec.title },
        output: gate,
      });
      pipe.setNode("not_simulatable", { state: "skipped", caption: "skipped (simulatable)" });
      renderSpec(spec);

      pipe.setNode("write_code", {
        state: "done",
        caption: `fixture · $0.00 · ${code.split("\n").length} lines`,
        input: spec,
        output: code,
        meta: { stage: "write_code", model: "fixture", fell_back: false, ms: 0, cost_usd: 0 },
      });

      const loadRes = await loadIntoSandbox(code, spec, false);
      if (loadRes.ok) {
        const summary = await verifyAllClaimsHeadless(spec);
        const noClaims = Boolean(summary.noClaims || summary.total === 0);
        pipe.setNode("repair", { state: "skipped", caption: "repair 0/2 · fixture" });
        pipe.setNode("ready", {
          state: summary.allPass ? "done" : "failed",
          caption: noClaims
            ? "ready · no claims to verify"
            : `${summary.passedCount}/${summary.total} claims pass`,
          output: summary.results,
        });
        window.SandboxHost.play();
        setPlayingUI(true);
        showBanner(
          noClaims
            ? `Loaded fixture "${name}": no claims to verify ($0.00).`
            : `Loaded fixture "${name}": ${summary.passedCount}/${summary.total} claims verified with seed 42 ($0.00).`,
          !summary.allPass
        );
      }
    } catch (err) {
      resetWorkspaceForNewRun("Fixture Load Error", err.message);
      showBanner(`Fixture load failed: ${err.message}`, true);
    } finally {
      state.busy = false;
      runBtn.disabled = false;
    }
  }

  // Transport controls
  playBtn.addEventListener("click", () => {
    if (!state.code) return;
    window.SandboxHost.play();
    setPlayingUI(true);
  });

  pauseBtn.addEventListener("click", () => {
    if (!state.code) return;
    window.SandboxHost.pause();
    setPlayingUI(false);
  });

  resetBtn.addEventListener("click", () => {
    if (!state.code) return;
    updateSeedLabel(42);
    window.MetricsChart.setTargetStep(null);
    window.MetricsChart.clear();
    window.SandboxHost.reset(state.params, 42, null);
  });

  speedSelect.addEventListener("change", () => {
    window.SandboxHost.setSpeed(Number(speedSelect.value || 1));
  });

  newSeedBtn.addEventListener("click", () => {
    if (!state.code) return;
    const nextSeed = Math.floor(Math.random() * 90000) + 100;
    updateSeedLabel(nextSeed);
    window.MetricsChart.setTargetStep(null);
    window.MetricsChart.clear();
    window.SandboxHost.reset(state.params, nextSeed, null);
  });

  if (regenerateBtn) {
    regenerateBtn.addEventListener("click", () => {
      if (!state.arxivUrl) return;
      runPipeline(state.arxivUrl, { force: true });
    });
  }

  // File & URL inputs
  pdfInput.addEventListener("change", () => {
    const file = pdfInput.files && pdfInput.files[0];
    state.droppedFile = null;
    pdfLabel.textContent = file ? file.name : "Drop or choose PDF";
  });

  if (pdfDropZone) {
    ["dragenter", "dragover"].forEach((evtName) => {
      pdfDropZone.addEventListener(evtName, (e) => {
        e.preventDefault();
        pdfDropZone.classList.add("drag-over");
      });
    });
    ["dragleave", "drop"].forEach((evtName) => {
      pdfDropZone.addEventListener(evtName, (e) => {
        e.preventDefault();
        pdfDropZone.classList.remove("drag-over");
      });
    });
    pdfDropZone.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        state.droppedFile = file;
        pdfLabel.textContent = file.name;
      }
    });
  }

  runBtn.addEventListener("click", () => runPipeline());

  arxivInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runPipeline();
    }
  });

  async function runDemoExample(key, arxivUrl) {
    if (state.busy) return;
    state.busy = true;
    resetWorkspaceForNewRun();
    state.arxivUrl = arxivUrl;
    state.paperKey = null;
    runBtn.disabled = true;
    if (regenerateBtn) regenerateBtn.disabled = true;
    hideBanner();
    window.PipelineDiagram.reset();

    try {
      const resp = await fetch(`/api/cache/${encodeURIComponent(key)}`);
      if (resp.ok) {
        const cachedRun = await resp.json();
        await hydrateCachedRun(cachedRun, cachedRun.paper_key || key);
        state.busy = false;
        runBtn.disabled = false;
        return;
      }
    } catch (_err) {
      // Fall back to live pipeline if demo_cache does not contain this key yet
    }

    state.busy = false;
    runBtn.disabled = false;
    await runPipeline(arxivUrl, { force: false });
  }

  exampleButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-key") || "";
      const arxivUrl = btn.getAttribute("data-arxiv") || "";
      arxivInput.value = arxivUrl;
      state.droppedFile = null;
      pdfInput.value = "";
      pdfLabel.textContent = "Drop or choose PDF";
      runDemoExample(key, arxivUrl);
    });
  });

  document.addEventListener("DOMContentLoaded", () => {
    window.PipelineDiagram.init();
    window.MetricsChart.init();
    renderMyPapersShelf();
    setControlsEnabled(false);
    checkHealth();
    const fixture = new URLSearchParams(window.location.search).get("fixture");
    if (fixture) {
      loadFixture(fixture);
    }
  });
})();
