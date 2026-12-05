"""Pydantic schemas for Paper-to-Playground API and Gemini structured extraction."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field

ClaimOp = Literal["gt", "lt", "between", "increases", "decreases", "converges"]


class StateVariable(BaseModel):
    name: str = Field(description="Short snake_case identifier for a simulation state variable.")
    meaning: str = Field(description="What this state variable represents in the paper.")


class ParameterSpec(BaseModel):
    name: str = Field(description="Clean snake_case JS identifier used as key in params object.")
    symbol: str = Field(description="Math symbol or short label from the paper, e.g. alpha, beta1, top_p.")
    default: float = Field(description="Default value within [min, max].")
    min: float = Field(description="Minimum slider value.")
    max: float = Field(description="Maximum slider value.")
    step: float = Field(description="Positive slider step increment.")
    meaning: str = Field(description="Concise explanation of this parameter.")
    paper_ref: str = Field(description="Location in paper, e.g. 'p.2, §2 / Eq.1'.")


class UpdateRule(BaseModel):
    description: str = Field(description="Human-readable summary of this update step.")
    pseudo_code: str = Field(description="Concise mathematical / algorithmic pseudo-code.")
    paper_ref: str = Field(description="Location in paper, e.g. 'p.2, Alg.1'.")


class MetricSpec(BaseModel):
    name: str = Field(description="Clean snake_case metric key returned by getMetrics().")
    meaning: str = Field(description="What this scalar metric measures at each step.")


class ClaimCheck(BaseModel):
    op: ClaimOp
    value: Optional[Union[float, List[float]]] = None


class ClaimTest(BaseModel):
    param_overrides: Dict[str, float]
    steps: int
    metric: str
    check: ClaimCheck


class ClaimSpec(BaseModel):
    id: str
    statement: str
    paper_ref: str
    test: ClaimTest


class SimulatabilityGate(BaseModel):
    simulatable: bool = Field(
        default=True,
        description=(
            "True if the paper's core mechanism can be faithfully simulated as a small 2D interactive "
            "Canvas toy model; False for pure surveys, opinion/policy papers, or non-mechanistic works."
        ),
    )
    toy_plan: str = Field(
        default="",
        description="Short 3-7 word label of the toy simulation (e.g. '2D anisotropic loss surface'); empty if not simulatable.",
    )
    reason: str = Field(
        default="",
        description="Concise 1-2 sentence explanation of why it is or is not simulatable at toy scale.",
    )
    closest_toy_mechanism: str = Field(
        default="",
        description=(
            "If not simulatable, suggest the closest concrete toy mechanism a student could explore instead; "
            "if simulatable, restate the core toy simplification concisely."
        ),
    )


class PaperSpec(BaseModel):
    title: str
    one_line_mechanism: str
    gate: SimulatabilityGate = Field(default_factory=SimulatabilityGate)
    state_variables: List[StateVariable]
    parameters: List[ParameterSpec]
    update_rules: List[UpdateRule]
    metrics: List[MetricSpec]
    claims: List[ClaimSpec]


class TraceInfo(BaseModel):
    stage: str
    model: str
    fell_back: bool = False
    ms: int
    fallback_from: Optional[str] = None
    input_tokens: int = 0
    output_tokens: int = 0
    thought_tokens: int = 0
    cost_usd: float = 0.0
    sig: Optional[str] = None


class GeminiCallMeta(BaseModel):
    model: str
    purpose: str
    ms: int
    fallback_from: Optional[str] = None


class SpecResponse(BaseModel):
    spec: PaperSpec
    paper_key: str
    spec_sig: str
    cached: bool = False
    cached_run: Optional[Dict[str, Any]] = None
    model: str
    purpose: str
    ms: int
    gemini: GeminiCallMeta
    trace: TraceInfo


class CodeRequest(BaseModel):
    spec: PaperSpec
    paper_key: Optional[str] = None
    spec_sig: str = ""
    bypass_cache: bool = False
    force: bool = False


class RawCodeOutput(BaseModel):
    code: str = Field(
        description=(
            "Self-contained plain JavaScript defining createSim(params, rand) and "
            "render(ctx, width, height, state). No markdown fences, no imports."
        )
    )


class CodeResponse(BaseModel):
    code: str
    paper_key: str
    code_sig: str
    cached: bool = False
    model: str
    purpose: str
    ms: int
    gemini: GeminiCallMeta
    trace: TraceInfo


class RepairRequest(BaseModel):
    spec: PaperSpec
    code: str
    failures: List[Dict[str, Any]]
    round: int = 1
    paper_key: str = ""
    spec_sig: str = ""
    code_sig: str = ""


class RawRepairOutput(BaseModel):
    code: str = Field(
        description="Full repaired self-contained JavaScript defining createSim(params, rand) and render(ctx, width, height, state). No markdown fences."
    )
    fix_summary: str = Field(
        description="Concise 1-sentence summary of what bug/mismatch was fixed."
    )


class RepairResponse(BaseModel):
    code: str
    code_sig: str
    fix_summary: str
    round: int
    model: str
    purpose: str
    ms: int
    gemini: GeminiCallMeta
    trace: TraceInfo


class SaveRunRequest(BaseModel):
    paper_key: str
    spec_sig: str
    code_sig: Optional[str] = None
    arxiv_url: Optional[str] = None
    model: Optional[str] = None
    spec: PaperSpec
    code: str = ""
    verification: List[Dict[str, Any]] = Field(default_factory=list)
    repair_log: List[Dict[str, Any]] = Field(default_factory=list)
    trace: List[Dict[str, Any]] = Field(default_factory=list)
    budget: Optional[Dict[str, Any]] = None
    total_cost_usd: float = 0.0


class SavedRunPayload(BaseModel):
    paper_key: str
    arxiv_url: Optional[str] = None
    model: str
    prompt_version: str
    spec: PaperSpec
    code: str
    verification: List[Dict[str, Any]] = Field(default_factory=list)
    repair_log: List[Dict[str, Any]] = Field(default_factory=list)
    trace: List[Dict[str, Any]] = Field(default_factory=list)
    budget: Optional[Dict[str, Any]] = None
    total_cost_usd: float = 0.0
    saved_at: str


# ---------------------------------------------------------------------------
# Flattened Gemini extraction schema (avoids Dict / Union branching in JSON Schema)
# ---------------------------------------------------------------------------


def _to_snake_id(raw: str, fallback: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_]+", "_", raw.strip()).strip("_").lower()
    if not cleaned:
        return fallback
    if cleaned[0].isdigit():
        cleaned = f"v_{cleaned}"
    return cleaned


class RawParamOverride(BaseModel):
    name: str = Field(description="Exact parameter name from parameters[].name.")
    value: float = Field(description="Numeric override value to test this claim.")


class RawClaimCheck(BaseModel):
    op: ClaimOp = Field(
        description="Comparison operator: gt, lt, between, increases, decreases, or converges."
    )
    threshold: Optional[float] = Field(
        default=None,
        description="Numeric threshold when op is gt or lt; null otherwise.",
    )
    range_min: Optional[float] = Field(
        default=None,
        description="Lower bound when op is between; null otherwise.",
    )
    range_max: Optional[float] = Field(
        default=None,
        description="Upper bound when op is between; null otherwise.",
    )


class RawClaimTest(BaseModel):
    param_overrides: List[RawParamOverride] = Field(
        description="Parameter overrides applied before running the claim test."
    )
    steps: int = Field(description="Number of simulation steps to run (between 40 and 600).")
    metric: str = Field(description="Exact metric name from metrics[].name to evaluate.")
    check: RawClaimCheck


class RawClaimSpec(BaseModel):
    id: str = Field(description="Short claim identifier like C1, C2, C3.")
    statement: str = Field(description="Testable claim derived from the paper.")
    paper_ref: str = Field(description="Location in paper, e.g. 'p.3, §3 / Eq.4'.")
    test: RawClaimTest


class RawPaperSpec(BaseModel):
    title: str = Field(description="Title of the paper.")
    one_line_mechanism: str = Field(
        description="One-sentence summary of the core mechanism AND what was simplified into a faithful toy model."
    )
    gate: SimulatabilityGate = Field(
        description="Simulatability gate assessment: whether the core mechanism works as a faithful 2D toy simulation."
    )
    state_variables: List[StateVariable] = Field(
        description="2 to 6 key state variables tracked by the simulation (empty if gate.simulatable is false)."
    )
    parameters: List[ParameterSpec] = Field(
        description="3 to 6 interactive slider parameters (empty if gate.simulatable is false)."
    )
    update_rules: List[UpdateRule] = Field(
        description="2 to 5 core mathematical update rules (empty if gate.simulatable is false)."
    )
    metrics: List[MetricSpec] = Field(
        description="2 to 3 scalar numeric metrics tracked each step (empty if gate.simulatable is false)."
    )
    claims: List[RawClaimSpec] = Field(
        description="2 to 4 concrete, deterministic claims testable by the toy simulation (empty if gate.simulatable is false)."
    )

    def to_canonical(self) -> PaperSpec:
        """Normalize names, bounds, and claim check format into canonical PaperSpec."""
        norm_params: List[ParameterSpec] = []
        param_name_map: Dict[str, str] = {}
        seen_params: set[str] = set()

        for idx, p in enumerate(self.parameters):
            cname = _to_snake_id(p.name, f"param_{idx + 1}")
            if cname in seen_params:
                cname = f"{cname}_{idx + 1}"
            seen_params.add(cname)
            param_name_map[p.name] = cname
            param_name_map[p.name.lower()] = cname
            param_name_map[cname] = cname

            lo = float(p.min)
            hi = float(p.max)
            if hi <= lo:
                hi = lo + (abs(lo) * 0.5 if lo != 0 else 1.0)
            default = min(max(float(p.default), lo), hi)
            step = float(p.step)
            if step <= 0:
                step = round((hi - lo) / 50.0, 6) or 0.01

            norm_params.append(
                ParameterSpec(
                    name=cname,
                    symbol=p.symbol.strip() or cname,
                    default=default,
                    min=lo,
                    max=hi,
                    step=step,
                    meaning=p.meaning.strip(),
                    paper_ref=p.paper_ref.strip() or "p.1",
                )
            )

        norm_metrics: List[MetricSpec] = []
        metric_name_map: Dict[str, str] = {}
        seen_metrics: set[str] = set()
        for idx, m in enumerate(self.metrics):
            cname = _to_snake_id(m.name, f"metric_{idx + 1}")
            if cname in seen_metrics:
                cname = f"{cname}_{idx + 1}"
            seen_metrics.add(cname)
            metric_name_map[m.name] = cname
            metric_name_map[m.name.lower()] = cname
            metric_name_map[cname] = cname
            norm_metrics.append(MetricSpec(name=cname, meaning=m.meaning.strip()))

        default_metric = norm_metrics[0].name if norm_metrics else "loss"

        norm_claims: List[ClaimSpec] = []
        for idx, c in enumerate(self.claims):
            overrides: Dict[str, float] = {}
            for ov in c.test.param_overrides:
                mapped = (
                    param_name_map.get(ov.name)
                    or param_name_map.get(ov.name.lower())
                    or param_name_map.get(_to_snake_id(ov.name, ""))
                )
                if mapped:
                    overrides[mapped] = float(ov.value)

            raw_metric = c.test.metric
            mapped_metric = (
                metric_name_map.get(raw_metric)
                or metric_name_map.get(raw_metric.lower())
                or metric_name_map.get(_to_snake_id(raw_metric, ""))
                or default_metric
            )

            steps = max(20, min(2000, int(c.test.steps)))
            op = c.test.check.op
            check_val: Optional[Union[float, List[float]]] = None
            if op in ("gt", "lt"):
                check_val = (
                    float(c.test.check.threshold)
                    if c.test.check.threshold is not None
                    else 0.0
                )
            elif op == "between":
                a = (
                    float(c.test.check.range_min)
                    if c.test.check.range_min is not None
                    else 0.0
                )
                b = (
                    float(c.test.check.range_max)
                    if c.test.check.range_max is not None
                    else a + 1.0
                )
                check_val = [min(a, b), max(a, b)]

            norm_claims.append(
                ClaimSpec(
                    id=c.id.strip() or f"C{idx + 1}",
                    statement=c.statement.strip(),
                    paper_ref=c.paper_ref.strip() or "p.1",
                    test=ClaimTest(
                        param_overrides=overrides,
                        steps=steps,
                        metric=mapped_metric,
                        check=ClaimCheck(op=op, value=check_val),
                    ),
                )
            )

        norm_state = [
            StateVariable(
                name=_to_snake_id(sv.name, f"state_{i + 1}"),
                meaning=sv.meaning.strip(),
            )
            for i, sv in enumerate(self.state_variables)
        ]

        norm_rules = [
            UpdateRule(
                description=r.description.strip(),
                pseudo_code=r.pseudo_code.strip(),
                paper_ref=r.paper_ref.strip() or "p.1",
            )
            for r in self.update_rules
        ]

        norm_gate = SimulatabilityGate(
            simulatable=bool(self.gate.simulatable),
            toy_plan=self.gate.toy_plan.strip(),
            reason=self.gate.reason.strip(),
            closest_toy_mechanism=self.gate.closest_toy_mechanism.strip(),
        )

        return PaperSpec(
            title=self.title.strip(),
            one_line_mechanism=self.one_line_mechanism.strip(),
            gate=norm_gate,
            state_variables=norm_state,
            parameters=norm_params,
            update_rules=norm_rules,
            metrics=norm_metrics,
            claims=norm_claims,
        )
