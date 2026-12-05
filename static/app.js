/* Paper-to-Playground frontend controller (M2: /api/spec -> /api/code -> Sandboxed Iframe + Live Chart). */

(function () {
  "use strict";

  const healthBadge = document.getElementById("health-badge");
  const arxivInput = document.getElementById("arxiv-input");
  const pdfInput = document.getElementById("pdf-input");
  const pdfDropZone = document.getElementById("pdf-drop-zone");
  const pdfLabel = document.getElementById("pdf-label");
  const runBtn = document.getElementById("run-btn");
  const statusBanner = document.getElementById("status-banner");
  const exampleButtons = document.querySelectorAll(".example-btn");

  const paperTitleEl = document.getElementById("paper-title");
  const mechanismEl = document.getElementById("one-line-mechanism");
  const paramsListEl = document.getElementById("params-list");
  const rulesListEl = document.getElementById("rules-list");
  const claimsListEl = document.getElementById("claims-list");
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
    params: {},
    seed: 42,
    playing: false,
    droppedFile: null,
    busy: false,
    sliderRefs: {},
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

  function resetStagePlaceholder(titleText, bodyText) {
    clearEl(canvasStageEl);
    const wrap = elWithText("div", "stage-placeholder");
    wrap.appendChild(elWithText("div", "placeholder-title", titleText));
    wrap.appendChild(elWithText("p", "", bodyText));
    canvasStageEl.appendChild(wrap);
  }

  function resetSpecPanels(titleText, bodyText) {
    paperTitleEl.textContent = titleText;
    paperTitleEl.classList.remove("muted");
    mechanismEl.textContent = bodyText;
    mechanismEl.classList.remove("muted");
    clearEl(paramsListEl);
    paramsListEl.classList.add("empty-state");
    paramsListEl.textContent = "Not applicable — stopped at simulatability gate.";
    clearEl(rulesListEl);
    rulesListEl.classList.add("empty-state");
    rulesListEl.textContent = "No simulation rules generated.";
    clearEl(claimsListEl);
    claimsListEl.classList.add("empty-state");
    claimsListEl.textContent = "No claim checks run.";
    clearEl(slidersListEl);
    slidersListEl.classList.add("empty-state");
    slidersListEl.textContent = "No interactive parameters.";
    state.sliderRefs = {};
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
      top.appendChild(elWithText("span", "paper-ref", p.paper_ref || "p.1"));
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
      top.appendChild(elWithText("span", "paper-ref", r.paper_ref || "p.1"));
      card.appendChild(top);
      if (r.pseudo_code) {
        card.appendChild(elWithText("div", "rule-code", r.pseudo_code));
      }
      rulesListEl.appendChild(card);
    });

    clearEl(claimsListEl);
    claimsListEl.classList.remove("empty-state");
    (spec.claims || []).forEach((c) => {
      const card = elWithText("div", "claim-item");
      const top = elWithText("div", "item-top");
      top.appendChild(elWithText("span", "item-title", `${c.id}: ${c.statement}`));
      top.appendChild(elWithText("span", "paper-ref", c.paper_ref || "p.1"));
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
      checkLine.appendChild(elWithText("span", "badge-muted", "Pending M3 check"));
      card.appendChild(checkLine);
      claimsListEl.appendChild(card);
    });

    clearEl(slidersListEl);
    slidersListEl.classList.remove("empty-state");
    (spec.parameters || []).forEach((p) => {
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
      input.min = String(p.min);
      input.max = String(p.max);
      input.step = String(p.step);
      input.value = String(p.default);
      input.addEventListener("input", () => {
        const val = Number(input.value);
        state.params[p.name] = val;
        valBadge.textContent = String(val);
        window.MetricsChart.clear();
        if (state.code) {
          window.SandboxHost.setParams(state.params);
        }
      });
      row.appendChild(input);

      const bounds = elWithText("div", "slider-bounds");
      bounds.appendChild(elWithText("span", "", String(p.min)));
      bounds.appendChild(elWithText("span", "", p.paper_ref || ""));
      bounds.appendChild(elWithText("span", "", String(p.max)));
      row.appendChild(bounds);

      slidersListEl.appendChild(row);
      state.sliderRefs[p.name] = { input, valBadge };
    });

    window.MetricsChart.setMetricsList(spec.metrics || []);
  }

  function loadIntoSandbox(code, spec) {
    const pipe = window.PipelineDiagram;
    pipe.setNode("sandbox", {
      state: "running",
      caption: "loading & checking budget...",
      input: { seed: state.seed, params: state.params, code_lines: code.split("\n").length },
      output: null,
    });

    window.MetricsChart.clear();
    updateSeedLabel(42);

    return new Promise((resolve) => {
      let settled = false;
      window.SandboxHost.mountAndLoad(
        canvasStageEl,
        { code, params: state.params, seed: 42 },
        {
          onReady: (budget) => {
            if (settled) return;
            settled = true;
            if (budget && budget.ok) {
              pipe.setNode("sandbox", {
                state: "done",
                caption: `ok · ${budget.avgStepMs.toFixed(2)} ms/step · ${budget.stateNumbers} nums`,
                output: budget,
              });
              setControlsEnabled(true);
              window.SandboxHost.setSpeed(Number(speedSelect.value || 1));
              window.SandboxHost.play();
              setPlayingUI(true);
              showBanner(
                `Simulation live for "${spec.title}" (${budget.avgStepMs.toFixed(2)} ms/step, ${budget.stateNumbers} state nums).`
              );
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
              showBanner(`Compute budget exceeded: ${reason}. Repair loop arrives in M3.`, true);
              resolve({ ok: false, budget });
            }
          },
          onMetrics: (msg) => {
            window.MetricsChart.push(msg.step, msg.values);
          },
          onError: (err) => {
            const msg = err?.message || "Sandbox runtime error";
            pipe.setNode("sandbox", {
              state: "failed",
              caption: `${err?.code === "too_slow" ? "too slow" : "error"}: ${msg.slice(0, 34)}`,
              output: err,
            });
            setPlayingUI(false);
            showBanner(`Simulation sandbox error: ${msg}`, true);
            if (!settled) {
              settled = true;
              resolve({ ok: false, error: err });
            }
          },
        }
      );
    });
  }

  async function checkHealth() {
    try {
      const resp = await fetch("/health");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const specModel = data.models?.spec || "unknown";
      const keyStatus = data.gemini_key_configured ? "key ok" : "no API key";
      healthBadge.textContent = `Online · ${data.milestone} · ${specModel} (${keyStatus})`;
      healthBadge.className = data.gemini_key_configured
        ? "status-pill status-ok"
        : "status-pill status-warn";
    } catch (err) {
      healthBadge.textContent = `Backend offline (${err.message})`;
      healthBadge.className = "status-pill status-error";
    }
  }

  async function runPipeline(overrideArxivUrl = null) {
    if (state.busy) return;
    const url = (overrideArxivUrl !== null ? overrideArxivUrl : arxivInput.value).trim();
    const file = overrideArxivUrl !== null ? null : (state.droppedFile || (pdfInput.files && pdfInput.files[0]));

    if (!url && !file) {
      showBanner("Paste an arXiv URL or select a PDF first.", true);
      return;
    }

    const pipe = window.PipelineDiagram;
    const inputSource = file ? { pdf_filename: file.name, size_bytes: file.size } : { arxiv_url: url };

    state.busy = true;
    state.code = null;
    runBtn.disabled = true;
    setControlsEnabled(false);
    setPlayingUI(false);
    hideBanner();

    pipe.reset();
    pipe.setNode("paper_in", {
      state: "running",
      caption: file ? `reading ${file.name}...` : "fetching arXiv PDF...",
      input: inputSource,
      output: null,
    });

    const transitionTimer = window.setTimeout(() => {
      if (!state.busy) return;
      pipe.setNode("paper_in", {
        state: "done",
        caption: file ? file.name : url.replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, "arXiv:"),
        output: { source: file ? file.name : url, status: "sent to Gemini" },
      });
      pipe.setNode("extract_spec", {
        state: "running",
        caption: "extracting spec & claims...",
        input: inputSource,
      });
    }, 550);

    try {
      // Step 1 & 2: /api/spec
      let specResp;
      if (file) {
        const form = new FormData();
        form.append("file", file);
        specResp = await fetch("/api/spec", { method: "POST", body: form });
      } else {
        specResp = await fetch("/api/spec", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ arxiv_url: url }),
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

      const spec = specPayload.spec;
      const specTrace = specPayload.trace || {
        stage: "extract_spec",
        model: specPayload.model,
        fell_back: false,
        ms: specPayload.ms,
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
        resetStagePlaceholder("Stopped at Toy-Scale Gate", gate.reason || "Paper requires large-scale compute or lacks a toy dynamical model.");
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

      const codeResp = await fetch("/api/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spec, paper_key: specPayload.paper_key }),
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

      const code = codePayload.code;
      state.code = code;
      const codeTrace = codePayload.trace || {
        stage: "write_code",
        model: codePayload.model,
        fell_back: false,
        ms: codePayload.ms,
      };
      const codeDur = codePayload.cached ? "cached" : pipe.formatDuration(codeTrace.ms);
      const codeCost = pipe.formatCost(codeTrace.cost_usd || 0);
      const lineCount = code.split("\n").length;

      pipe.setNode("write_code", {
        state: "done",
        caption: `${pipe.shortModelName(codeTrace.model)}${codeTrace.fell_back ? " (fallback)" : ""} · ${codeDur} · ${codeCost} · ${lineCount} lines`,
        input: spec,
        output: code,
        meta: codeTrace,
      });

      // Step 5: Load into Sandboxed Iframe + Budget Check
      await loadIntoSandbox(code, spec);
    } catch (err) {
      window.clearTimeout(transitionTimer);
      showBanner(`Pipeline failed: ${err.message}`, true);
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
    window.MetricsChart.clear();
    window.SandboxHost.reset(state.params, 42);
  });

  speedSelect.addEventListener("change", () => {
    window.SandboxHost.setSpeed(Number(speedSelect.value || 1));
  });

  newSeedBtn.addEventListener("click", () => {
    if (!state.code) return;
    const nextSeed = Math.floor(Math.random() * 90000) + 100;
    updateSeedLabel(nextSeed);
    window.MetricsChart.clear();
    window.SandboxHost.reset(state.params, nextSeed);
  });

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

  exampleButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const arxivUrl = btn.getAttribute("data-arxiv") || "";
      arxivInput.value = arxivUrl;
      state.droppedFile = null;
      pdfInput.value = "";
      pdfLabel.textContent = "Drop or choose PDF";
      runPipeline(arxivUrl);
    });
  });

  async function loadFixture(name) {
    const pipe = window.PipelineDiagram;
    state.busy = true;
    runBtn.disabled = true;
    setControlsEnabled(false);
    setPlayingUI(false);
    hideBanner();
    pipe.reset();

    try {
      const resp = await fetch(`/api/fixture/${encodeURIComponent(name)}`);
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(payload.detail || `HTTP ${resp.status}`);
      }
      const spec = payload.spec;
      const code = payload.code;
      state.code = code;

      pipe.setNode("paper_in", {
        state: "done",
        caption: `${payload.paper_key || name} (fixture)`,
        input: { fixture: name },
        output: { paper_key: payload.paper_key || name },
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
      pipe.setNode("not_simulatable", {
        state: "skipped",
        caption: "skipped (simulatable)",
      });
      renderSpec(spec);

      pipe.setNode("write_code", {
        state: "done",
        caption: `fixture · $0.00 · ${code.split("\n").length} lines`,
        input: spec,
        output: code,
        meta: { stage: "write_code", model: "fixture", fell_back: false, ms: 0, cost_usd: 0 },
      });
      await loadIntoSandbox(code, spec);
      showBanner(`Loaded local fixture "${name}" (${spec.title}) with zero Gemini calls.`);
    } catch (err) {
      showBanner(`Fixture load failed: ${err.message}`, true);
    } finally {
      state.busy = false;
      runBtn.disabled = false;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    window.PipelineDiagram.init();
    window.MetricsChart.init();
    setControlsEnabled(false);
    checkHealth();
    const fixture = new URLSearchParams(window.location.search).get("fixture");
    if (fixture) {
      loadFixture(fixture);
    }
  });
})();
