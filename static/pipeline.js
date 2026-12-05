/* Live Pipeline Diagram + Trace Inspector Side Drawer (XSS-safe DOM & SVG). */

(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  const NODE_META = {
    paper_in: { title: "1. Paper in", gemini: false, defaultCaption: "arXiv URL or PDF" },
    extract_spec: { title: "2. Extract spec", gemini: true, defaultCaption: "awaiting paper" },
    gate: { title: "3. Toy-scale gate?", gemini: false, defaultCaption: "simulatable check" },
    not_simulatable: { title: "Stop: not toy-scale", gemini: false, defaultCaption: "closest toy mechanism" },
    write_code: { title: "4. Write sim code", gemini: true, defaultCaption: "awaiting gate" },
    sandbox: { title: "5. Sandbox + budget", gemini: false, defaultCaption: "awaiting code" },
    verify: { title: "6. Verify (seed 42)", gemini: false, defaultCaption: "awaiting sandbox" },
    repair: { title: "7. Repair sim", gemini: true, defaultCaption: "repair 0/2 · standby" },
    ready: { title: "8. Playground ready", gemini: false, defaultCaption: "awaiting verify" },
  };

  const STATE_ICON = {
    idle: "○",
    running: "◉",
    done: "✓",
    failed: "✕",
    skipped: "–",
  };

  const STATE_COLOR = {
    idle: "#475569",
    running: "#38bdf8",
    done: "#22c55e",
    failed: "#ef4444",
    skipped: "#334155",
  };

  const nodeStore = {};
  let repairRound = 0;
  let maxRepairRounds = 2;
  let activeDrawerNode = null;

  let canvasEl = null;
  let svgEl = null;
  let drawerEl = null;
  let backdropEl = null;
  let drawerTitleEl = null;
  let drawerGeminiEl = null;
  let drawerStateEl = null;
  let drawerCaptionEl = null;
  let drawerMetaEl = null;
  let drawerInputEl = null;
  let drawerOutputEl = null;
  let drawerCloseBtn = null;
  let costTotalEl = null;
  let costOverrideLabel = null;
  const runningTimers = new Map();

  function stopNodeTimer(id) {
    const entry = runningTimers.get(id);
    if (entry) {
      window.clearInterval(entry.intervalId);
      runningTimers.delete(id);
    }
  }

  function stopAllTimers() {
    runningTimers.forEach((entry) => window.clearInterval(entry.intervalId));
    runningTimers.clear();
  }

  function startNodeTimer(id, baseCaption) {
    stopNodeTimer(id);
    const startedAt = Date.now();
    const intervalId = window.setInterval(() => {
      if (!nodeStore[id] || nodeStore[id].state !== "running") {
        stopNodeTimer(id);
        return;
      }
      const sec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
      nodeStore[id].caption = `${baseCaption} · ${sec} s`;
      renderNode(id);
    }, 1000);
    runningTimers.set(id, { intervalId, startedAt, baseCaption });
  }

  function formatCost(usd) {
    const n = Number(usd || 0);
    if (!Number.isFinite(n) || n <= 0) return "$0.00";
    if (n < 0.1) return `$${n.toFixed(3)}`;
    return `$${n.toFixed(2)}`;
  }

  function getTotalCost() {
    let total = 0;
    Object.values(nodeStore).forEach((info) => {
      if (!info || !info.meta) return;
      const c = info.meta.total_cost_usd !== undefined ? info.meta.total_cost_usd : info.meta.cost_usd;
      if (typeof c === "number" && Number.isFinite(c)) total += c;
    });
    return total;
  }

  function updateTotalCost() {
    if (!costTotalEl) return;
    if (costOverrideLabel) {
      costTotalEl.textContent = costOverrideLabel;
      return;
    }
    costTotalEl.textContent = `this run: ${formatCost(getTotalCost())}`;
  }

  function setCostOverrideLabel(label) {
    costOverrideLabel = label || null;
    updateTotalCost();
  }

  function formatPayload(val) {
    if (val === undefined || val === null || val === "") {
      return "(none yet)";
    }
    if (typeof val === "string") {
      return val;
    }
    try {
      return JSON.stringify(val, null, 2);
    } catch (_err) {
      return String(val);
    }
  }

  function shortModelName(model) {
    if (!model) return "gemini";
    return String(model)
      .replace(/^gemini-4-/, "")
      .replace(/^gemini-/, "");
  }

  function formatDuration(ms) {
    if (ms === undefined || ms === null) return "";
    if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
    return `${Math.round(ms)} ms`;
  }

  function getNodeButton(id) {
    return document.querySelector(`.pipe-node[data-node="${id}"]`);
  }

  function renderNode(id) {
    const btn = getNodeButton(id);
    const info = nodeStore[id];
    if (!btn || !info) return;

    btn.classList.remove("state-idle", "state-running", "state-done", "state-failed", "state-skipped");
    btn.classList.add(`state-${info.state}`);

    const iconEl = btn.querySelector(".node-status-icon");
    if (iconEl) iconEl.textContent = STATE_ICON[info.state] || "○";

    const capEl = btn.querySelector(".node-caption");
    if (capEl) {
      capEl.textContent = info.caption || NODE_META[id]?.defaultCaption || "";
      capEl.title = capEl.textContent;
    }

    if (activeDrawerNode === id && drawerEl && !drawerEl.classList.contains("hidden")) {
      populateDrawer(id);
    }
  }

  function populateDrawer(id) {
    const info = nodeStore[id];
    const metaDef = NODE_META[id];
    if (!info || !metaDef) return;

    drawerTitleEl.textContent = metaDef.title;
    drawerGeminiEl.classList.toggle("hidden", !metaDef.gemini);
    drawerStateEl.textContent = info.state;
    drawerStateEl.className = `status-pill-sm state-${info.state}`;
    drawerCaptionEl.textContent = info.caption || metaDef.defaultCaption;

    while (drawerMetaEl.firstChild) {
      drawerMetaEl.removeChild(drawerMetaEl.firstChild);
    }

    if (info.meta && typeof info.meta === "object") {
      drawerMetaEl.classList.remove("hidden");
      const entries = [
        ["stage", info.meta.stage],
        ["model", info.meta.model],
        ["fell_back", info.meta.fell_back !== undefined ? String(Boolean(info.meta.fell_back)) : null],
        ["ms", info.meta.ms !== undefined ? `${info.meta.ms} ms` : null],
        ["in_tok", info.meta.input_tokens !== undefined ? String(info.meta.input_tokens) : null],
        ["out_tok", info.meta.output_tokens !== undefined ? String(info.meta.output_tokens) : null],
        ["thought_tok", info.meta.thought_tokens ? String(info.meta.thought_tokens) : null],
        ["cost", info.meta.cost_usd !== undefined ? formatCost(info.meta.cost_usd) : null],
      ];
      entries.forEach(([k, v]) => {
        if (v === undefined || v === null || v === "") return;
        const chip = document.createElement("span");
        chip.className = "trace-chip";
        chip.textContent = `${k}: ${v}`;
        drawerMetaEl.appendChild(chip);
      });
    } else {
      drawerMetaEl.classList.add("hidden");
    }

    drawerInputEl.textContent = formatPayload(info.input);
    drawerOutputEl.textContent = formatPayload(info.output);
  }

  function openDrawer(id) {
    if (!drawerEl || !nodeStore[id]) return;
    activeDrawerNode = id;
    populateDrawer(id);
    backdropEl.classList.remove("hidden");
    drawerEl.classList.remove("hidden");
    drawerEl.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    if (!drawerEl) return;
    activeDrawerNode = null;
    backdropEl.classList.add("hidden");
    drawerEl.classList.add("hidden");
    drawerEl.setAttribute("aria-hidden", "true");
  }

  function svgElCreate(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    return el;
  }

  function edgeColor(fromId, toId, forceColor = null) {
    if (forceColor) return forceColor;
    const fromState = nodeStore[fromId]?.state || "idle";
    const toState = nodeStore[toId]?.state || "idle";
    if (toState === "skipped" || fromState === "skipped") return STATE_COLOR.skipped;
    if (toState === "failed") return STATE_COLOR.failed;
    if (toState === "running") return STATE_COLOR.running;
    if (fromState === "done" && (toState === "done" || toState === "running")) {
      return toState === "done" ? STATE_COLOR.done : STATE_COLOR.running;
    }
    if (fromState === "done") return "#64748b";
    return STATE_COLOR.idle;
  }

  function drawEdges() {
    if (!canvasEl || !svgEl) return;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    while (svgEl.firstChild) {
      svgEl.removeChild(svgEl.firstChild);
    }
    svgEl.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
    svgEl.setAttribute("width", String(rect.width));
    svgEl.setAttribute("height", String(rect.height));

    const defs = svgElCreate("defs");
    Object.entries(STATE_COLOR).concat([["muted", "#64748b"]]).forEach(([key, color]) => {
      const marker = svgElCreate("marker", {
        id: `arrow-${key}`,
        viewBox: "0 0 10 10",
        refX: "8",
        refY: "5",
        markerWidth: "6",
        markerHeight: "6",
        orient: "auto-start-reverse",
      });
      marker.appendChild(svgElCreate("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: color }));
      defs.appendChild(marker);
    });
    svgEl.appendChild(defs);

    const boxOf = (id) => {
      const el = getNodeButton(id);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left - rect.left,
        right: r.right - rect.left,
        top: r.top - rect.top,
        bottom: r.bottom - rect.top,
        cx: r.left - rect.left + r.width / 2,
        cy: r.top - rect.top + r.height / 2,
      };
    };

    const markerKeyForColor = (color) => {
      for (const [k, v] of Object.entries(STATE_COLOR)) {
        if (v === color) return k;
      }
      return "muted";
    };

    const addPath = (d, color, { dashed = false, label = null, lx = 0, ly = 0, pillBg = "#0b0f17" } = {}) => {
      const mKey = markerKeyForColor(color);
      const path = svgElCreate("path", {
        d,
        fill: "none",
        stroke: color,
        "stroke-width": color === STATE_COLOR.idle || color === STATE_COLOR.skipped ? "1.6" : "2.2",
        "marker-end": `url(#arrow-${mKey})`,
      });
      if (dashed) path.setAttribute("stroke-dasharray", "5 4");
      svgEl.appendChild(path);

      if (label) {
        const w = Math.max(30, label.length * 6.8 + 12);
        const h = 18;
        svgEl.appendChild(
          svgElCreate("rect", {
            x: lx - w / 2,
            y: ly - h / 2,
            width: w,
            height: h,
            rx: 9,
            fill: pillBg,
            stroke: color,
            "stroke-width": "1",
          })
        );
        const text = svgElCreate("text", {
          x: lx,
          y: ly + 3.5,
          "text-anchor": "middle",
          fill: color === STATE_COLOR.idle ? "#94a3b8" : "#e2e8f0",
          "font-size": "10.5",
          "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
          "font-weight": "600",
        });
        text.textContent = label;
        svgEl.appendChild(text);
      }
    };

    const b = {
      paper_in: boxOf("paper_in"),
      extract_spec: boxOf("extract_spec"),
      gate: boxOf("gate"),
      not_simulatable: boxOf("not_simulatable"),
      write_code: boxOf("write_code"),
      sandbox: boxOf("sandbox"),
      verify: boxOf("verify"),
      repair: boxOf("repair"),
      ready: boxOf("ready"),
    };

    // Row 1 horizontal edges
    const horiz = [
      ["paper_in", "extract_spec", null],
      ["extract_spec", "gate", null],
      ["gate", "write_code", "yes"],
      ["write_code", "sandbox", null],
      ["sandbox", "verify", null],
      ["verify", "ready", "pass"],
    ];

    horiz.forEach(([from, to, lbl]) => {
      const a = b[from];
      const c = b[to];
      if (!a || !c) return;
      const x1 = a.right + 2;
      const y1 = a.cy;
      const x2 = c.left - 3;
      const y2 = c.cy;
      const color = edgeColor(from, to);
      addPath(`M ${x1} ${y1} L ${x2} ${y2}`, color, {
        dashed: nodeStore[to]?.state === "skipped",
        label: lbl,
        lx: (x1 + x2) / 2,
        ly: y1 - 12,
      });
    });

    // Gate -> Stop (no)
    if (b.gate && b.not_simulatable) {
      const x = b.gate.cx;
      const y1 = b.gate.bottom + 2;
      const y2 = b.not_simulatable.top - 3;
      const stopActive = nodeStore.gate?.state === "failed" || nodeStore.not_simulatable?.state === "done";
      const color = stopActive ? STATE_COLOR.failed : edgeColor("gate", "not_simulatable");
      addPath(`M ${x} ${y1} L ${x} ${y2}`, color, {
        dashed: nodeStore.not_simulatable?.state === "skipped",
        label: "no",
        lx: x + 20,
        ly: (y1 + y2) / 2,
      });
    }

    // Verify -> Repair (fail / err)
    if (b.verify && b.repair) {
      const x = b.verify.cx;
      const y1 = b.verify.bottom + 2;
      const y2 = b.repair.top - 3;
      const repairActive =
        nodeStore.repair?.state === "running" ||
        nodeStore.repair?.state === "done" ||
        repairRound > 0;
      const color = repairActive ? "#f59e0b" : edgeColor("verify", "repair");
      addPath(`M ${x} ${y1} L ${x} ${y2}`, color, {
        label: "fail",
        lx: x + 24,
        ly: (y1 + y2) / 2,
      });
    }

    // Curved repair loop arrow: Node 7 (repair left side) -> Node 5 (sandbox bottom)
    if (b.repair && b.sandbox) {
      const startX = b.repair.left - 2;
      const startY = b.repair.cy;
      const endX = b.sandbox.cx;
      const endY = b.sandbox.bottom + 4;
      const cp1X = endX - 24;
      const cp1Y = startY;
      const cp2X = endX - 18;
      const cp2Y = endY + 26;
      const active =
        nodeStore.repair?.state === "running" ||
        nodeStore.repair?.state === "done" ||
        repairRound > 0;
      const color =
        nodeStore.repair?.state === "running"
          ? STATE_COLOR.running
          : active
          ? "#f59e0b"
          : "#475569";

      const labelText = `repair ${repairRound}/${maxRepairRounds}`;
      // Approximate midpoint of cubic Bezier at t=0.5
      const midX = 0.125 * startX + 0.375 * cp1X + 0.375 * cp2X + 0.125 * endX;
      const midY = 0.125 * startY + 0.375 * cp1Y + 0.375 * cp2Y + 0.125 * endY;

      addPath(`M ${startX} ${startY} C ${cp1X} ${cp1Y}, ${cp2X} ${cp2Y}, ${endX} ${endY}`, color, {
        dashed: !active,
        label: labelText,
        lx: midX - 8,
        ly: midY + 4,
      });
    }
  }

  function reset() {
    stopAllTimers();
    repairRound = 0;
    costOverrideLabel = null;
    Object.keys(NODE_META).forEach((id) => {
      nodeStore[id] = {
        state: "idle",
        caption: NODE_META[id].defaultCaption,
        input: null,
        output: null,
        meta: null,
      };
      renderNode(id);
    });
    updateTotalCost();
    drawEdges();
  }

  function setNode(id, updates = {}) {
    if (!nodeStore[id]) return;
    Object.assign(nodeStore[id], updates);
    if (updates.state === "running") {
      const base = (updates.caption || nodeStore[id].caption || "running").replace(/\s*·\s*\d+\s*s$/, "");
      startNodeTimer(id, base);
    } else if (updates.state !== undefined) {
      stopNodeTimer(id);
    }
    renderNode(id);
    updateTotalCost();
    drawEdges();
  }

  function setRepairRound(round, max = 2) {
    repairRound = round;
    maxRepairRounds = max;
    drawEdges();
  }

  function getSnapshot() {
    const order = [
      "paper_in",
      "extract_spec",
      "gate",
      "not_simulatable",
      "write_code",
      "sandbox",
      "verify",
      "repair",
      "ready",
    ];
    return order.map((id) => ({
      nodeId: id,
      repairRound: id === "repair" ? repairRound : undefined,
      updates: {
        state: nodeStore[id]?.state || "idle",
        caption: nodeStore[id]?.caption || "",
        input: nodeStore[id]?.input ?? null,
        output: nodeStore[id]?.output ?? null,
        meta: nodeStore[id]?.meta ?? null,
      },
    }));
  }

  async function replayTrace(events, delayMs = 200) {
    reset();
    for (const ev of events || []) {
      if (ev.repairRound !== undefined) {
        setRepairRound(ev.repairRound, ev.maxRepairRounds || 2);
      }
      if (ev.nodeId) {
        setNode(ev.nodeId, ev.updates || {});
      }
      if (delayMs > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      }
    }
  }

  function init() {
    canvasEl = document.getElementById("pipeline-canvas");
    svgEl = document.getElementById("pipeline-svg");
    drawerEl = document.getElementById("trace-drawer");
    backdropEl = document.getElementById("drawer-backdrop");
    drawerTitleEl = document.getElementById("drawer-node-title");
    drawerGeminiEl = document.getElementById("drawer-gemini-badge");
    drawerStateEl = document.getElementById("drawer-state-pill");
    drawerCaptionEl = document.getElementById("drawer-caption");
    drawerMetaEl = document.getElementById("drawer-meta");
    drawerInputEl = document.getElementById("drawer-input");
    drawerOutputEl = document.getElementById("drawer-output");
    drawerCloseBtn = document.getElementById("drawer-close-btn");
    costTotalEl = document.getElementById("pipeline-cost-total");

    document.querySelectorAll(".pipe-node").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-node");
        if (id) openDrawer(id);
      });
    });

    if (drawerCloseBtn) drawerCloseBtn.addEventListener("click", closeDrawer);
    if (backdropEl) backdropEl.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDrawer();
    });

    if (typeof ResizeObserver !== "undefined" && canvasEl) {
      const ro = new ResizeObserver(() => drawEdges());
      ro.observe(canvasEl);
    } else {
      window.addEventListener("resize", drawEdges);
    }

    reset();
  }

  window.PipelineDiagram = {
    init,
    reset,
    setNode,
    setRepairRound,
    replayTrace,
    getSnapshot,
    getTotalCost,
    setCostOverrideLabel,
    drawEdges,
    shortModelName,
    formatDuration,
    formatCost,
  };
})();
