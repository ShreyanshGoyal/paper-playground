/* Paper-to-Playground frontend controller (M0 scaffold). */

(function () {
  "use strict";

  const healthBadge = document.getElementById("health-badge");
  const arxivInput = document.getElementById("arxiv-input");
  const pdfInput = document.getElementById("pdf-input");
  const pdfLabel = document.getElementById("pdf-label");
  const runBtn = document.getElementById("run-btn");
  const statusBanner = document.getElementById("status-banner");
  const exampleButtons = document.querySelectorAll(".example-btn");
  const metricsCanvas = document.getElementById("metrics-chart");

  function showNotice(message) {
    statusBanner.textContent = message;
    statusBanner.classList.remove("hidden");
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
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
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

  pdfInput.addEventListener("change", () => {
    const file = pdfInput.files && pdfInput.files[0];
    pdfLabel.textContent = file ? file.name : "Drop or choose PDF";
  });

  runBtn.addEventListener("click", () => {
    const url = arxivInput.value.trim();
    const file = pdfInput.files && pdfInput.files[0];
    if (!url && !file) {
      showNotice("Paste an arXiv URL or select a PDF first.");
      return;
    }
    showNotice(
      "M0 scaffold is live. Paper parsing (/api/spec) and simulation generation (/api/code) will be wired in M1–M2."
    );
  });

  exampleButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const arxivUrl = btn.getAttribute("data-arxiv") || "";
      arxivInput.value = arxivUrl;
      showNotice(
        `Selected ${btn.textContent.trim()}. Instant /api/cache demo playback and live /api/spec extraction arrive in M1–M4.`
      );
    });
  });

  document.addEventListener("DOMContentLoaded", () => {
    drawEmptyChart();
    checkHealth();
  });
})();
