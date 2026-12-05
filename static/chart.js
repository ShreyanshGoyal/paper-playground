/* Tiny hand-written Canvas 2D live metric line chart (zero external dependencies). */

(function () {
  "use strict";

  const PALETTE = ["#38bdf8", "#22c55e", "#f59e0b", "#f472b6", "#a78bfa"];
  const MAX_POINTS = 350;

  let canvasEl = null;
  let legendEl = null;
  let metricNames = [];
  let points = []; // [{ step, values }]
  let targetStep = null;

  function formatNum(v) {
    if (v === Infinity) return "∞";
    if (v === -Infinity) return "-∞";
    if (Number.isNaN(v)) return "NaN";
    const abs = Math.abs(v);
    if (abs === 0) return "0";
    if (abs >= 1000 || abs < 0.001) return v.toExponential(2);
    return v.toFixed(3).replace(/\.?0+$/, "");
  }

  function renderLegend() {
    if (!legendEl) return;
    while (legendEl.firstChild) legendEl.removeChild(legendEl.firstChild);

    if (!metricNames.length) {
      legendEl.textContent = "Waiting for simulation metrics...";
      legendEl.className = "chart-legend muted";
      return;
    }

    legendEl.className = "chart-legend chart-legend-items";
    const latest = points.length ? points[points.length - 1].values : {};

    metricNames.forEach((name, idx) => {
      const item = document.createElement("span");
      item.className = "legend-metric";

      const dot = document.createElement("i");
      dot.className = "dot";
      dot.style.background = PALETTE[idx % PALETTE.length];
      item.appendChild(dot);

      const val = latest && latest[name] !== undefined ? Number(latest[name]) : null;
      const text = document.createElement("span");
      text.textContent = val !== null ? `${name}: ${formatNum(val)}` : name;
      item.appendChild(text);

      legendEl.appendChild(item);
    });
  }

  function draw() {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#070b12";
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 12;
    const padT = 14;
    const padB = 22;
    const plotW = Math.max(10, w - padL - padR);
    const plotH = Math.max(10, h - padT - padB);

    // Subtle horizontal gridlines
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }

    if (!points.length || !metricNames.length) {
      ctx.fillStyle = "#64748b";
      ctx.font = "12px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Metrics will stream live once simulation starts", w / 2, h / 2 + 4);
      renderLegend();
      return;
    }

    // Compute global finite min/max across plotted series
    let minY = Infinity;
    let maxY = -Infinity;
    points.forEach((pt) => {
      metricNames.forEach((name) => {
        const v = Number(pt.values?.[name]);
        if (Number.isFinite(v)) {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      });
    });

    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
      ctx.fillStyle = "#fca5a5";
      ctx.font = "12px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText("Diverged (NaN / Infinity)", w / 2, h / 2 + 4);
      renderLegend();
      return;
    }

    if (Math.abs(maxY - minY) < 1e-9) {
      minY -= 0.5;
      maxY += 0.5;
    }

    // Y-axis min/max labels
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10.5px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.fillText(formatNum(maxY), padL - 6, padT + 8);
    ctx.fillText(formatNum((minY + maxY) / 2), padL - 6, padT + plotH / 2 + 4);
    ctx.fillText(formatNum(minY), padL - 6, padT + plotH);

    // X-axis step labels
    const firstStep = points[0].step;
    const lastStep = points[points.length - 1].step;
    const maxStep = targetStep !== null ? Math.max(lastStep, targetStep) : lastStep;
    const spanStep = maxStep - firstStep;
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10.5px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.fillText(`t=${firstStep}`, padL, h - 6);
    ctx.textAlign = "right";
    ctx.fillText(`t=${maxStep}`, w - padR, h - 6);

    // Draw each metric polyline
    const denomX = Math.max(1, points.length - 1);
    const spanY = maxY - minY;
    const xFor = (i) =>
      spanStep > 0
        ? padL + ((points[i].step - firstStep) / spanStep) * plotW
        : padL + (i / denomX) * plotW;

    metricNames.forEach((name, idx) => {
      ctx.strokeStyle = PALETTE[idx % PALETTE.length];
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;

      for (let i = 0; i < points.length; i++) {
        const v = Number(points[i].values?.[name]);
        if (!Number.isFinite(v)) {
          started = false;
          continue;
        }
        const x = xFor(i);
        const y = padT + (1 - (v - minY) / spanY) * plotH;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    });

    if (targetStep !== null && spanStep > 0 && targetStep >= firstStep && targetStep <= maxStep) {
      const tx = padL + ((targetStep - firstStep) / spanStep) * plotW;
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.5;
      if (ctx.setLineDash) ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(tx, padT);
      ctx.lineTo(tx, padT + plotH);
      ctx.stroke();
      if (ctx.setLineDash) ctx.setLineDash([]);
      ctx.fillStyle = "#f59e0b";
      ctx.font = "10px ui-monospace, monospace";
      ctx.textAlign = tx > padL + plotW * 0.78 ? "right" : "left";
      ctx.fillText(`target t=${targetStep}`, tx > padL + plotW * 0.78 ? tx - 4 : tx + 4, padT + 10);
      ctx.restore();
    }

    renderLegend();
  }

  function init() {
    canvasEl = document.getElementById("metrics-chart");
    legendEl = document.getElementById("chart-legend");
    draw();
  }

  function setMetricsList(specs) {
    metricNames = (specs || []).map((m) => m.name);
    points = [];
    targetStep = null;
    draw();
  }

  function setTargetStep(step) {
    targetStep =
      step !== null && step !== undefined && Number.isFinite(Number(step))
        ? Number(step)
        : null;
    draw();
  }

  function clear() {
    points = [];
    draw();
  }

  function push(step, values) {
    if (!values || typeof values !== "object") return;
    if (!metricNames.length) {
      metricNames = Object.keys(values);
    }
    points.push({ step: Number(step || 0), values });
    if (points.length > MAX_POINTS) {
      points.shift();
    }
    draw();
  }

  window.MetricsChart = {
    init,
    setMetricsList,
    setTargetStep,
    clear,
    push,
    draw,
  };
})();
