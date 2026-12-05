/* Parent-side deterministic claim verifier (zero eval; runs on numeric series from sandbox). */

(function (root) {
  "use strict";

  function fmt(n) {
    if (n === Infinity) return "∞";
    if (n === -Infinity) return "-∞";
    if (Number.isNaN(n)) return "NaN";
    const abs = Math.abs(n);
    if (abs === 0) return "0";
    if (abs >= 1000 || abs < 0.001) return n.toExponential(2);
    return n.toFixed(4).replace(/\.?0+$/, "");
  }

  function mean(arr) {
    if (!arr.length) return NaN;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function evaluateClaim(claim, result) {
    const test = claim.test || {};
    const check = test.check || {};
    const op = check.op;
    const val = check.value;
    const metric = test.metric || "metric";

    if (!result || result.error) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: false,
        tooSlow: Boolean(result && result.tooSlow),
        measured: result ? result.error : "No result returned",
        expected: `${op}${val !== null && val !== undefined ? " " + JSON.stringify(val) : ""}`,
        summary: `Error: ${result ? result.error : "no result"}`,
      };
    }

    if (result.timedOut) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: false,
        tooSlow: true,
        measured: `timed out (${result.elapsedMs || 3000} ms)`,
        expected: "finish within 3 s",
        summary: "Timed out (>3 s)",
      };
    }

    const rawSeries = Array.isArray(result.series) ? result.series : [];
    const series = rawSeries.map((x) => Number(x));
    if (!series.length) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: false,
        tooSlow: Boolean(result.tooSlow),
        measured: "empty series",
        expected: op,
        summary: "Empty metric series",
      };
    }

    let firstPosInf = -1;
    let firstNegInf = -1;
    let firstNaN = -1;
    for (let i = 0; i < series.length; i++) {
      const x = series[i];
      if (x === Infinity && firstPosInf === -1) firstPosInf = i;
      else if (x === -Infinity && firstNegInf === -1) firstNegInf = i;
      else if (Number.isNaN(x) && firstNaN === -1) firstNaN = i;
    }

    const divThreshold = Number(val);
    if (
      op === "gt" &&
      Number.isFinite(divThreshold) &&
      divThreshold >= 10 &&
      firstPosInf !== -1 &&
      (firstNaN === -1 || firstPosInf < firstNaN)
    ) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: true,
        tooSlow: Boolean(result.tooSlow),
        avgStepMs: result.avgStepMs || 0,
        measured: firstNaN !== -1 ? "diverged to ∞ (then NaN)" : "diverged to ∞",
        expected: `> ${divThreshold}`,
        summary: `${metric} diverged to ∞ > ${divThreshold}`,
      };
    }

    if (firstNaN !== -1) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: false,
        tooSlow: Boolean(result.tooSlow),
        measured: "NaN detected",
        expected: `${op}${val !== null && val !== undefined ? " " + JSON.stringify(val) : ""}`,
        summary: `NaN in ${metric}`,
      };
    }

    if (firstPosInf !== -1 || firstNegInf !== -1) {
      return {
        claim_id: claim.id,
        statement: claim.statement,
        paper_ref: claim.paper_ref,
        metric,
        passed: false,
        tooSlow: Boolean(result.tooSlow),
        measured: firstPosInf !== -1 ? "Infinity" : "-Infinity",
        expected: `${op}${val !== null && val !== undefined ? " " + JSON.stringify(val) : ""}`,
        summary: `Unexpected ${firstPosInf !== -1 ? "Infinity" : "-Infinity"} in ${metric}`,
      };
    }

    const n = series.length;
    const last = series[n - 1];
    const k = Math.max(1, Math.floor(n * 0.2));
    const firstSlice = series.slice(0, k);
    const lastSlice = series.slice(n - k);

    let passed = false;
    let measured = "";
    let expected = "";
    let summary = "";

    if (op === "gt") {
      const thresh = Number(val);
      passed = last > thresh;
      measured = `final ${metric} = ${fmt(last)}`;
      expected = `> ${fmt(thresh)}`;
      summary = passed
        ? `final ${metric} ${fmt(last)} > ${fmt(thresh)}`
        : `final ${metric} ${fmt(last)}, expected > ${fmt(thresh)}`;
    } else if (op === "lt") {
      const thresh = Number(val);
      passed = last < thresh;
      measured = `final ${metric} = ${fmt(last)}`;
      expected = `< ${fmt(thresh)}`;
      summary = passed
        ? `final ${metric} ${fmt(last)} < ${fmt(thresh)}`
        : `final ${metric} ${fmt(last)}, expected < ${fmt(thresh)}`;
    } else if (op === "between") {
      const arr = Array.isArray(val) ? val : [0, 1];
      const a = Math.min(Number(arr[0]), Number(arr[1]));
      const b = Math.max(Number(arr[0]), Number(arr[1]));
      passed = last >= a && last <= b;
      measured = `final ${metric} = ${fmt(last)}`;
      expected = `in [${fmt(a)}, ${fmt(b)}]`;
      summary = passed
        ? `final ${metric} ${fmt(last)} ∈ [${fmt(a)}, ${fmt(b)}]`
        : `final ${metric} ${fmt(last)}, expected ∈ [${fmt(a)}, ${fmt(b)}]`;
    } else if (op === "increases") {
      const m0 = mean(firstSlice);
      const m1 = mean(lastSlice);
      passed = m1 > m0;
      measured = `first20%=${fmt(m0)} → last20%=${fmt(m1)}`;
      expected = "last20% > first20%";
      summary = passed
        ? `${metric} ${fmt(m0)} → ${fmt(m1)} (increased)`
        : `${metric} ${fmt(m0)} → ${fmt(m1)}, expected increase`;
    } else if (op === "decreases") {
      const m0 = mean(firstSlice);
      const m1 = mean(lastSlice);
      passed = m1 < m0;
      measured = `first20%=${fmt(m0)} → last20%=${fmt(m1)}`;
      expected = "last20% < first20%";
      summary = passed
        ? `${metric} ${fmt(m0)} → ${fmt(m1)} (decreased)`
        : `${metric} ${fmt(m0)} → ${fmt(m1)}, expected decrease`;
    } else if (op === "converges") {
      const spanAll = Math.max(...series) - Math.min(...series);
      const spanTail = Math.max(...lastSlice) - Math.min(...lastSlice);
      passed = spanAll === 0 ? spanTail === 0 : spanTail < 0.05 * spanAll;
      const pct = spanAll === 0 ? 0 : (spanTail / spanAll) * 100;
      measured = `tail spread ${fmt(spanTail)} (${pct.toFixed(1)}% of total ${fmt(spanAll)})`;
      expected = "tail spread < 5% of total";
      summary = passed
        ? `${metric} tail spread ${pct.toFixed(1)}% < 5%`
        : `${metric} tail spread ${pct.toFixed(1)}%, expected < 5%`;
    } else {
      measured = `unknown op ${op}`;
      expected = "valid check op";
      summary = `Unsupported check op: ${op}`;
    }

    return {
      claim_id: claim.id,
      statement: claim.statement,
      paper_ref: claim.paper_ref,
      metric,
      passed,
      tooSlow: Boolean(result.tooSlow),
      avgStepMs: result.avgStepMs || 0,
      measured,
      expected,
      summary,
    };
  }

  const api = { evaluateClaim };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.ClaimVerifier = api;
})(typeof window !== "undefined" ? window : globalThis);
