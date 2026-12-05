/* Paper-to-Playground frontend controller (M1 + Live Pipeline Diagram nodes 1-3). */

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
  const metricsCanvas = document.getElementById("metrics-chart");

  const paperTitleEl = document.getElementById("paper-title");
  const mechanismEl = document.getElementById("one-line-mechanism");
  const paramsListEl = document.getElementById("params-list");
  const rulesListEl = document.getElementById("rules-list");
  const claimsListEl = document.getElementById("claims-list");
  const slidersListEl = document.getElementById("sliders-list");

  const state = {
    spec: null,
    params: {},
    droppedFile: null,
    busy: false,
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
    while (el.firstChild) {
      el.removeChild(el.firstChild);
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
  }

  function renderSpec(spec) {
    state.spec = spec;
    state.params = {};

    paperTitleEl.textContent = spec.title || "Untitled Paper";
    paperTitleEl.classList.remove("muted");
    mechanismEl.textContent = spec.one_line_mechanism || "";
    mechanismEl.classList.remove("muted");

    // Parameters + paper_ref
    clearEl(paramsListEl);
    paramsListEl.classList.remove("empty-state");
    (spec.parameters || []).forEach((p) => {
      state.params[p.name] = p.default;
      const card = elWithText("div", "param-item");
      const top = elWithText("div", "item-top");
      top.appendChild(elWithText("span", "item-title", `${p.symbol} (${p.name}) = ${p.default}`));
      top.appendChild(elWithText("span", "paper-ref", p.paper_ref || "p.1"));
      card.appendChild(top);
      card.appendChild(
        elWithText("div", "item-meta", `${p.meaning} · range [${p.min}, ${p.max}]`)
      );
      paramsListEl.appendChild(card);
    });

    // Update rules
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

    // Claims preview (M3 will run headless verification + repair)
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

    // Auto-generated parameter sliders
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
      });
      row.appendChild(input);

      const bounds = elWithText("div", "slider-bounds");
      bounds.appendChild(elWithText("span", "", String(p.min)));
      bounds.appendChild(elWithText("span", "", p.paper_ref || ""));
      bounds.appendChild(elWithText("span", "", String(p.max)));
      row.appendChild(bounds);

      slidersListEl.appendChild(row);
    });
  }

  function drawEmptyChart() {
    if (!metricsCanvas) return;
    const ctx = metricsCanvas.getContext("2d");
    if (!ctx) return;
    const w = metricsCanvas.width;
    const h = metricsCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#070b12";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    for (let y = 30; y < h; y += 40) {
      ctx.beginPath();
      ctx.moveTo(12, y);
      ctx.lineTo(w - 12, y);
      ctx.stroke();
    }

    ctx.fillStyle = "#64748b";
    ctx.font = "13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Live metrics chart ready (M2)", w / 2, h / 2 + 4);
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

  async function runSpecExtraction(overrideArxivUrl = null) {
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
    runBtn.disabled = true;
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
      let resp;
      if (file) {
        const form = new FormData();
        form.append("file", file);
        resp = await fetch("/api/spec", { method: "POST", body: form });
      } else {
        resp = await fetch("/api/spec", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ arxiv_url: url }),
        });
      }

      const payload = await resp.json().catch(() => ({}));
      window.clearTimeout(transitionTimer);

      if (!resp.ok) {
        const detail = payload.detail || `HTTP ${resp.status}`;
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

      const spec = payload.spec;
      const trace = payload.trace || {
        stage: "extract_spec",
        model: payload.model,
        fell_back: false,
        ms: payload.ms,
      };
      const modelShort = pipe.shortModelName(trace.model);
      const fbSuffix = trace.fell_back ? " (fallback)" : "";
      const dur = payload.cached ? "cached" : pipe.formatDuration(trace.ms);
      const paramCount = (spec.parameters || []).length;
      const claimCount = (spec.claims || []).length;

      pipe.setNode("paper_in", {
        state: "done",
        caption: payload.paper_key || (file ? file.name : "arXiv PDF"),
        input: inputSource,
        output: { paper_key: payload.paper_key, cached: Boolean(payload.cached) },
      });

      pipe.setNode("extract_spec", {
        state: "done",
        caption: `${modelShort}${fbSuffix} · ${dur} · ${paramCount}p, ${claimCount}c`,
        input: inputSource,
        output: spec,
        meta: trace,
      });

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
        showBanner(
          `Gate stopped: ${gate.reason} Closest toy mechanism: ${gate.closest_toy_mechanism}`,
          true
        );
      } else {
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
        showBanner(
          `Spec & gate passed for "${spec.title}" (${claimCount} claims). Nodes 4–8 light up in M2–M3.`
        );
      }
    } catch (err) {
      window.clearTimeout(transitionTimer);
      showBanner(`Spec extraction failed: ${err.message}`, true);
    } finally {
      state.busy = false;
      runBtn.disabled = false;
    }
  }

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

  runBtn.addEventListener("click", () => {
    runSpecExtraction();
  });

  arxivInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runSpecExtraction();
    }
  });

  exampleButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const arxivUrl = btn.getAttribute("data-arxiv") || "";
      arxivInput.value = arxivUrl;
      state.droppedFile = null;
      pdfInput.value = "";
      pdfLabel.textContent = "Drop or choose PDF";
      runSpecExtraction(arxivUrl);
    });
  });

  document.addEventListener("DOMContentLoaded", () => {
    window.PipelineDiagram.init();
    drawEmptyChart();
    checkHealth();
  });
})();
