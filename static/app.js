/* Paper-to-Playground frontend controller (M1: /api/spec orchestration & XSS-safe DOM rendering). */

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
  const geminiLogListEl = document.getElementById("gemini-log-list");
  const progressSteps = document.querySelectorAll("#progress-bar .step");

  const state = {
    spec: null,
    params: {},
    droppedFile: null,
    geminiLog: [],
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

  function setProgress(activeName, doneNames = []) {
    const doneSet = new Set(doneNames);
    progressSteps.forEach((el) => {
      const name = el.getAttribute("data-step");
      el.classList.remove("active", "done");
      if (doneSet.has(name)) {
        el.classList.add("done");
      } else if (name === activeName) {
        el.classList.add("active");
      }
    });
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

  function appendGeminiLog(entry) {
    state.geminiLog.push(entry);
    clearEl(geminiLogListEl);
    geminiLogListEl.classList.remove("empty-state");
    state.geminiLog.forEach((item) => {
      const box = elWithText("div", "gemini-entry");
      const top = elWithText("div", "gemini-entry-top");
      const modelLabel = item.fallback_from
        ? `${item.model} (fallback from ${item.fallback_from})`
        : item.model;
      top.appendChild(elWithText("span", "gemini-model", modelLabel));
      top.appendChild(elWithText("span", "gemini-ms", `${item.ms} ms`));
      box.appendChild(top);
      box.appendChild(elWithText("div", "gemini-purpose", item.purpose));
      geminiLogListEl.appendChild(box);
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

    state.busy = true;
    runBtn.disabled = true;
    hideBanner();
    setProgress("reading", []);

    // Briefly advance visual indicator to extracting while Gemini processes PDF
    const extractTimer = window.setTimeout(() => {
      if (state.busy) setProgress("extracting", ["reading"]);
    }, 900);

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
      if (!resp.ok) {
        throw new Error(payload.detail || `HTTP ${resp.status}`);
      }

      window.clearTimeout(extractTimer);
      setProgress("writing", ["reading", "extracting"]);
      renderSpec(payload.spec);
      appendGeminiLog(payload.gemini || { model: payload.model, purpose: payload.purpose, ms: payload.ms });
      showBanner(
        `Spec extracted for "${payload.spec.title}" (${payload.spec.claims.length} claims ready). Simulation synthesis lands in M2.`
      );
    } catch (err) {
      window.clearTimeout(extractTimer);
      setProgress(null, []);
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
    drawEmptyChart();
    checkHealth();
  });
})();
