/* Sandboxed iframe host for generated simulations (zero eval/new Function on parent page). */

(function () {
  "use strict";

  let activeIframe = null;
  let activeCallbacks = {};
  let activeToken = 0;
  let claimWaiters = new Map();

  function buildSrcdoc(instanceToken) {
    return [
      "<!DOCTYPE html>",
      "<html><head><meta charset='utf-8'>",
      "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';\">",
      "<style>",
      "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#070b12;}",
      "canvas{display:block;width:100%;height:100%;}",
      "</style></head><body>",
      "<canvas id='sim-canvas'></canvas>",
      "<script>",
      "(function(){",
      "  'use strict';",
      `  const TOKEN = ${JSON.stringify(instanceToken)};`,
      "  function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}",
      "  function post(msg){ window.parent.postMessage(Object.assign({ __token: TOKEN }, msg), '*'); }",
      "  function cloneObj(o){ return JSON.parse(JSON.stringify(o || {})); }",
      "  function countNumbers(val, seen, limit){",
      "    if (val === null || val === undefined) return 0;",
      "    const t = typeof val;",
      "    if (t === 'number') return 1;",
      "    if (t !== 'object') return 0;",
      "    if (seen.has(val)) return 0;",
      "    seen.add(val);",
      "    let total = 0;",
      "    if (Array.isArray(val)) {",
      "      for (let i = 0; i < val.length; i++) {",
      "        total += countNumbers(val[i], seen, limit - total);",
      "        if (total >= limit) return total;",
      "      }",
      "    } else {",
      "      const keys = Object.keys(val);",
      "      for (let i = 0; i < keys.length; i++) {",
      "        total += countNumbers(val[keys[i]], seen, limit - total);",
      "        if (total >= limit) return total;",
      "      }",
      "    }",
      "    return total;",
      "  }",
      "",
      "  const canvas = document.getElementById('sim-canvas');",
      "  const ctx = canvas.getContext('2d');",
      "  let cssWidth = 640, cssHeight = 480;",
      "  let simExports = null;",
      "  let sim = null;",
      "  let baseParams = {};",
      "  let currentParams = {};",
      "  let currentSeed = 42;",
      "  let stepCount = 0;",
      "  let playing = false;",
      "  let speed = 1;",
      "  let stopAtStep = null;",
      "  let lastMetricSend = 0;",
      "  let lastFrameTime = 0;",
      "  let stepAccumulator = 0;",
      "  let recentStepTimes = [];",
      "  let slowReported = false;",
      "  let scriptEl = null;",
      "",
      "  function resizeCanvas(){",
      "    const rect = canvas.getBoundingClientRect();",
      "    cssWidth = Math.max(200, Math.floor(rect.width || window.innerWidth || 640));",
      "    cssHeight = Math.max(160, Math.floor(rect.height || window.innerHeight || 480));",
      "    const dpr = Math.min(window.devicePixelRatio || 1, 2);",
      "    canvas.width = Math.floor(cssWidth * dpr);",
      "    canvas.height = Math.floor(cssHeight * dpr);",
      "    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);",
      "    drawCurrent();",
      "  }",
      "  window.addEventListener('resize', resizeCanvas);",
      "",
      "  window.addEventListener('error', function(e){",
      "    playing = false;",
      "    post({ type: 'error', code: 'runtime_error', message: e.message || 'Runtime error', stack: (e.error && e.error.stack) || '' });",
      "  });",
      "  window.addEventListener('unhandledrejection', function(e){",
      "    playing = false;",
      "    const r = e.reason;",
      "    post({ type: 'error', code: 'runtime_error', message: (r && r.message) || String(r || 'Unhandled rejection'), stack: (r && r.stack) || '' });",
      "  });",
      "",
      "  function drawCurrent(){",
      "    if (!sim || !simExports || typeof simExports.render !== 'function') return;",
      "    try {",
      "      simExports.render(ctx, cssWidth, cssHeight, sim.getState());",
      "    } catch (err) {",
      "      playing = false;",
      "      post({ type: 'error', code: 'render_error', message: err.message || String(err), stack: err.stack || '' });",
      "    }",
      "  }",
      "",
      "  function emitMetrics(force){",
      "    if (!sim) return;",
      "    const now = performance.now();",
      "    if (!force && now - lastMetricSend < 95) return;",
      "    lastMetricSend = now;",
      "    const avgStepMs = recentStepTimes.length",
      "      ? recentStepTimes.reduce((a, b) => a + b, 0) / recentStepTimes.length",
      "      : 0;",
      "    post({ type: 'metrics', step: stepCount, values: sim.getMetrics(), avgStepMs: avgStepMs });",
      "  }",
      "",
      "  function initLiveSim(seed, targetStopStep){",
      "    if (!simExports || typeof simExports.createSim !== 'function') return;",
      "    currentSeed = seed;",
      "    stepCount = 0;",
      "    stepAccumulator = 0;",
      "    recentStepTimes = [];",
      "    slowReported = false;",
      "    stopAtStep = (targetStopStep !== undefined && targetStopStep !== null && Number.isFinite(Number(targetStopStep)))",
      "      ? Math.max(1, Math.floor(Number(targetStopStep)))",
      "      : null;",
      "    sim = simExports.createSim(cloneObj(currentParams), mulberry32(currentSeed));",
      "    drawCurrent();",
      "    emitMetrics(true);",
      "  }",
      "",
      "  function runBudgetCheck(params, seed){",
      "    const benchSim = simExports.createSim(cloneObj(params), mulberry32(seed));",
      "    const benchSteps = 20;",
      "    let totalMs = 0;",
      "    let maxStepMs = 0;",
      "    let stepsDone = 0;",
      "    for (let i = 0; i < benchSteps; i++) {",
      "      const t0 = performance.now();",
      "      benchSim.step();",
      "      const dt = performance.now() - t0;",
      "      totalMs += dt;",
      "      if (dt > maxStepMs) maxStepMs = dt;",
      "      stepsDone++;",
      "      if (totalMs > 250) break;",
      "    }",
      "    const avgStepMs = stepsDone > 0 ? totalMs / stepsDone : 0;",
      "    const stateNumbers = countNumbers(benchSim.getState(), new WeakSet(), 10001);",
      "    const tooSlow = avgStepMs >= 2.0;",
      "    const stateTooBig = stateNumbers > 10000;",
      "    return {",
      "      ok: !tooSlow && !stateTooBig,",
      "      avgStepMs: Number(avgStepMs.toFixed(4)),",
      "      maxStepMs: Number(maxStepMs.toFixed(4)),",
      "      stateNumbers: stateNumbers,",
      "      tooSlow: tooSlow,",
      "      stateTooBig: stateTooBig",
      "    };",
      "  }",
      "",
      "  function loadCode(code, params, seed, specBaseParams){",
      "    playing = false;",
      "    stopAtStep = null;",
      "    currentParams = cloneObj(params || {});",
      "    baseParams = cloneObj(specBaseParams || params || {});",
      "    currentSeed = seed !== undefined ? seed : 42;",
      "    window.__simExports = null;",
      "    if (scriptEl && scriptEl.parentNode) scriptEl.parentNode.removeChild(scriptEl);",
      "    scriptEl = document.createElement('script');",
      "    scriptEl.textContent = 'window.__simExports = (function(){\"use strict\";\\n' + code + '\\nreturn { createSim: typeof createSim===\"function\"?createSim:null, render: typeof render===\"function\"?render:null };})();';",
      "    document.body.appendChild(scriptEl);",
      "    simExports = window.__simExports;",
      "    if (!simExports || typeof simExports.createSim !== 'function' || typeof simExports.render !== 'function') {",
      "      post({ type: 'error', code: 'interface_error', message: 'Generated code must define createSim(params, rand) and render(ctx, width, height, state).', stack: '' });",
      "      return;",
      "    }",
      "    let budget;",
      "    try {",
      "      budget = runBudgetCheck(baseParams, currentSeed);",
      "      initLiveSim(currentSeed, null);",
      "    } catch (err) {",
      "      post({ type: 'error', code: 'runtime_error', message: err.message || String(err), stack: err.stack || '' });",
      "      return;",
      "    }",
      "    post({ type: 'ready', budget: budget });",
      "    if (!budget.ok) {",
      "      const reason = budget.tooSlow",
      "        ? 'too slow (' + budget.avgStepMs.toFixed(2) + ' ms/step, limit < 2 ms)'",
      "        : 'state exceeds 10,000 numbers (' + budget.stateNumbers + ')';",
      "      post({ type: 'error', code: budget.tooSlow ? 'too_slow' : 'state_too_large', message: 'Compute budget exceeded: ' + reason, budget: budget });",
      "    }",
      "  }",
      "",
      "  function runClaimHeadless(claimId, test, seed, claimBaseParams){",
      "    if (!simExports || typeof simExports.createSim !== 'function') {",
      "      post({ type: 'error', code: 'interface_error', message: 'Simulation not loaded.', stack: '' });",
      "      return;",
      "    }",
      "    try {",
      "      const effectiveBase = claimBaseParams !== undefined ? claimBaseParams : baseParams;",
      "      const merged = Object.assign(cloneObj(effectiveBase), cloneObj((test && test.param_overrides) || {}));",
      "      const claimSim = simExports.createSim(merged, mulberry32(seed !== undefined ? seed : 42));",
      "      const steps = Math.min(Math.max(1, Number((test && test.steps) || 100)), 2000);",
      "      const metricName = test && test.metric;",
      "      const series = [];",
      "      const tStart = performance.now();",
      "      let timedOut = false;",
      "      for (let i = 0; i < steps; i++) {",
      "        claimSim.step();",
      "        const m = claimSim.getMetrics() || {};",
      "        series.push(Number(m[metricName]));",
      "        if (performance.now() - tStart > 3000) {",
      "          timedOut = true;",
      "          break;",
      "        }",
      "      }",
      "      const elapsedMs = performance.now() - tStart;",
      "      const avgStepMs = series.length > 0 ? elapsedMs / series.length : 0;",
      "      post({",
      "        type: 'claim_result',",
      "        claim_id: claimId,",
      "        series: series,",
      "        stepsRun: series.length,",
      "        elapsedMs: Number(elapsedMs.toFixed(2)),",
      "        avgStepMs: Number(avgStepMs.toFixed(4)),",
      "        timedOut: timedOut,",
      "        tooSlow: avgStepMs >= 2.0",
      "      });",
      "    } catch (err) {",
      "      post({ type: 'claim_result', claim_id: claimId, error: err.message || String(err), stack: err.stack || '', series: [] });",
      "    }",
      "  }",
      "",
      "  function tick(ts){",
      "    requestAnimationFrame(tick);",
      "    if (!playing || !sim) { lastFrameTime = ts; return; }",
      "    if (!lastFrameTime) lastFrameTime = ts;",
      "    const dtSec = Math.min(0.1, (ts - lastFrameTime) / 1000);",
      "    lastFrameTime = ts;",
      "    stepAccumulator += dtSec * 30 * speed;",
      "    let stepsToRun = Math.min(20, Math.floor(stepAccumulator));",
      "    if (stepsToRun <= 0) return;",
      "    stepAccumulator -= stepsToRun;",
      "    if (stopAtStep !== null) {",
      "      if (stepCount >= stopAtStep) {",
      "        const reached = stepCount;",
      "        playing = false;",
      "        stopAtStep = null;",
      "        drawCurrent();",
      "        emitMetrics(true);",
      "        post({ type: 'paused_at_step', step: reached });",
      "        return;",
      "      }",
      "      stepsToRun = Math.min(stepsToRun, stopAtStep - stepCount);",
      "    }",
      "    try {",
      "      for (let i = 0; i < stepsToRun; i++) {",
      "        const t0 = performance.now();",
      "        sim.step();",
      "        const elapsed = performance.now() - t0;",
      "        recentStepTimes.push(elapsed);",
      "        if (recentStepTimes.length > 25) recentStepTimes.shift();",
      "        stepCount++;",
      "      }",
      "      if (!slowReported && recentStepTimes.length >= 10) {",
      "        const avg = recentStepTimes.reduce((a, b) => a + b, 0) / recentStepTimes.length;",
      "        if (avg >= 2.0) {",
      "          slowReported = true;",
      "          playing = false;",
      "          post({ type: 'error', code: 'too_slow', message: 'Simulation too slow (' + avg.toFixed(2) + ' ms/step >= 2 ms limit)', avgStepMs: avg });",
      "          return;",
      "        }",
      "      }",
      "      drawCurrent();",
      "      if (stopAtStep !== null && stepCount >= stopAtStep) {",
      "        const reached = stepCount;",
      "        playing = false;",
      "        stopAtStep = null;",
      "        emitMetrics(true);",
      "        post({ type: 'paused_at_step', step: reached });",
      "        return;",
      "      }",
      "      emitMetrics(false);",
      "    } catch (err) {",
      "      playing = false;",
      "      post({ type: 'error', code: 'runtime_error', message: err.message || String(err), stack: err.stack || '' });",
      "    }",
      "  }",
      "  requestAnimationFrame(tick);",
      "",
      "  window.addEventListener('message', function(ev){",
      "    const d = ev.data;",
      "    if (!d || typeof d !== 'object') return;",
      "    switch (d.type) {",
      "      case 'load': loadCode(d.code, d.params, d.seed, d.base_params); break;",
      "      case 'set_params':",
      "        currentParams = cloneObj(d.params || currentParams);",
      "        try { initLiveSim(currentSeed, null); } catch (err) { post({ type: 'error', code: 'runtime_error', message: err.message || String(err), stack: err.stack || '' }); }",
      "        break;",
      "      case 'play': playing = true; lastFrameTime = 0; break;",
      "      case 'pause': playing = false; break;",
      "      case 'set_speed': speed = Math.max(0.25, Math.min(8, Number(d.speed || 1))); break;",
      "      case 'reset':",
      "        if (d.params) currentParams = cloneObj(d.params);",
      "        try { initLiveSim(d.seed !== undefined ? d.seed : 42, d.stop_at_step); } catch (err) { post({ type: 'error', code: 'runtime_error', message: err.message || String(err), stack: err.stack || '' }); }",
      "        break;",
      "      case 'run_claim': runClaimHeadless(d.claim_id, d.test, d.seed, d.base_params); break;",
      "    }",
      "  });",
      "",
      "  resizeCanvas();",
      "  post({ type: 'booted' });",
      "})();",
      "<\/script></body></html>",
    ].join("\n");
  }

  function rejectPendingClaims(reason) {
    claimWaiters.forEach((entry) => {
      window.clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    });
    claimWaiters.clear();
  }

  window.addEventListener("message", (ev) => {
    if (!activeIframe || ev.source !== activeIframe.contentWindow) return;
    const data = ev.data;
    if (!data || typeof data !== "object" || data.__token !== activeToken) return;

    switch (data.type) {
      case "booted":
        if (activeCallbacks.onBooted) activeCallbacks.onBooted();
        break;
      case "ready":
        if (activeCallbacks.onReady) activeCallbacks.onReady(data.budget);
        break;
      case "metrics":
        if (activeCallbacks.onMetrics) activeCallbacks.onMetrics(data);
        break;
      case "error":
        if (activeCallbacks.onError) activeCallbacks.onError(data);
        break;
      case "paused_at_step":
        if (activeCallbacks.onPausedAtStep) activeCallbacks.onPausedAtStep(data.step);
        break;
      case "claim_result": {
        const waiter = claimWaiters.get(data.claim_id);
        if (waiter) {
          claimWaiters.delete(data.claim_id);
          window.clearTimeout(waiter.timer);
          waiter.resolve(data);
        }
        break;
      }
    }
  });

  function postToSandbox(msg) {
    if (!activeIframe || !activeIframe.contentWindow) return;
    activeIframe.contentWindow.postMessage(msg, "*");
  }

  function mountAndLoad(containerEl, { code, params, base_params, seed = 42 }, callbacks = {}) {
    rejectPendingClaims("Sandbox reloaded");
    activeToken += 1;
    const myToken = activeToken;
    let loadSent = false;

    activeCallbacks = {
      ...callbacks,
      onBooted: () => {
        if (loadSent || myToken !== activeToken) return;
        loadSent = true;
        postToSandbox({
          type: "load",
          code,
          params,
          base_params: base_params || params,
          seed,
        });
      },
    };

    while (containerEl.firstChild) {
      containerEl.removeChild(containerEl.firstChild);
    }

    const iframe = document.createElement("iframe");
    iframe.className = "sim-iframe";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("title", "Sandboxed paper simulation");
    activeIframe = iframe;
    iframe.srcdoc = buildSrcdoc(myToken);
    containerEl.appendChild(iframe);
  }

  function runClaim(claimId, test, seed = 42, base_params = undefined) {
    return new Promise((resolve, reject) => {
      if (!activeIframe || !activeIframe.contentWindow) {
        reject(new Error("Simulation sandbox is not mounted."));
        return;
      }
      const timer = window.setTimeout(() => {
        claimWaiters.delete(claimId);
        resolve({
          claim_id: claimId,
          series: [],
          timedOut: true,
          tooSlow: true,
          error: "Claim verification timed out after 3.5 s.",
        });
      }, 3500);
      claimWaiters.set(claimId, { resolve, reject, timer });
      postToSandbox({ type: "run_claim", claim_id: claimId, test, seed, base_params });
    });
  }

  window.SandboxHost = {
    mountAndLoad,
    setParams: (params) => postToSandbox({ type: "set_params", params }),
    play: () => postToSandbox({ type: "play" }),
    pause: () => postToSandbox({ type: "pause" }),
    setSpeed: (speed) => postToSandbox({ type: "set_speed", speed }),
    reset: (params, seed = 42, stopAtStep = null) =>
      postToSandbox({ type: "reset", params, seed, stop_at_step: stopAtStep }),
    runClaim,
  };
})();
