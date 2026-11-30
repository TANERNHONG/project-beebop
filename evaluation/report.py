import json
import math

from .common import GUIDELINE_VERSION, MODELS


def result(status, detail, **measurements):
    return {"status": status, "detail": detail, **measurements}


def assessed(passed, detail, **measurements):
    return result("pass" if passed else "fail", detail, **measurements)


def fraction(data, key, default):
    value = float(data.get(key, default))
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{key} must be a positive finite number")
    return value


def matching_speaker_recordings(scenarios):
    if not all(scenario.get("speaker_recordings_complete") for scenario in scenarios):
        return False
    first = scenarios[0].get("speaker_recordings", {})
    return bool(first) and all(first.values()) and all(
        scenario.get("speaker_recordings") == first for scenario in scenarios[1:]
    )


def measure_improvement(ensemble, baselines, target):
    if not matching_speaker_recordings([ensemble, *baselines.values()]):
        return result("pending", "Run the ensemble and all three single models on the same speaker evaluation recordings.")
    measured = {name: row["overall"]["cpwer"]["rate"] for name, row in baselines.items()}
    ensemble_rate = ensemble["overall"]["cpwer"]["rate"]
    if ensemble_rate is None or None in measured.values():
        return result("pending", "The speaker evaluation recordings need reference words.")
    best_model = min(measured, key=measured.get)
    baseline_rate = measured[best_model]
    improvement = (baseline_rate - ensemble_rate) / baseline_rate if baseline_rate else None
    return assessed(
        improvement is not None and improvement + 1e-12 >= target,
        "Relative reduction in cpWER from the best single model.",
        best_model=best_model, baseline_cpwer=baseline_rate, ensemble_cpwer=ensemble_rate,
        relative_improvement=improvement, target=target,
    )


def measure_der(ensemble, baseline):
    if not matching_speaker_recordings([ensemble, baseline]):
        return result("pending", "Supply a week-four DER baseline from the same speaker evaluation recordings.")
    current = ensemble["overall"]["der"]["rate"]
    reference = baseline["overall"]["der"]["rate"]
    if current is None or reference is None:
        return result("pending", "The speaker evaluation recordings need reference speech.")
    return assessed(current <= reference + 1e-9, "DER change from week four.", current=current, baseline=reference)


def measure_hallucination(coverage, complete):
    violations = {key: row["unsupported_words"] for key, row in coverage.items() if row["unsupported_words"]}
    if violations:
        return result("fail", "At least one output token has no raw ASR candidate.", recordings=violations)
    if not coverage or not complete or not all(row["provenance_complete"] for row in coverage.values()):
        return result("pending", "Complete the speaker evaluation set with raw ASR candidates preserved.")
    return result("pass", "Every output token appeared in a raw ASR candidate for its recording.")


def measure_consistency(coverage):
    values = {key: row["consistent"] for key, row in coverage.items() if row["consistent"] is not None}
    if not values:
        return result("pending", "Run the same recording at least three times with pinned inputs.")
    return assessed(all(values.values()), "Exact transcript text comparison across repeated runs.", recordings=values)


def measure_offline(evidence):
    if not evidence or not evidence.get("capture"):
        return result("pending", "Supply an outbound connection capture from an egress-blocked inference run.")
    connections = evidence["outbound_connections"]
    if type(connections) is not int or connections < 0:
        raise ValueError("offline.outbound_connections must be a nonnegative integer")
    return assessed(
        evidence.get("egress_blocked") is True and evidence.get("completed") is True and connections == 0,
        "Completed inference with egress blocked and zero outbound connections.",
        outbound_connections=connections, capture=evidence["capture"],
    )


def measure_time(samples, minimum_audio, target, action, *, require_gpu=False):
    measured = []
    for sample in samples:
        if not sample.get("recording"):
            raise ValueError(f"{action} evidence requires a recording identifier")
        if require_gpu and not sample.get("gpu"):
            raise ValueError(f"{action} evidence requires a GPU identifier")
        audio = fraction(sample, "audio_seconds", 0)
        elapsed = fraction(sample, "elapsed_seconds", 0)
        if audio >= minimum_audio - 0.05:
            measured.append({**sample, "elapsed_to_audio_ratio": elapsed / audio})
    if not measured:
        return result("pending", f"Supply {action} timings for recordings at least {minimum_audio // 60} minutes long.")
    max_ratio = max(row["elapsed_to_audio_ratio"] for row in measured)
    return assessed(max_ratio <= target, f"Observed {action} time divided by recording length.", target=target, recordings=measured)


def read_json(path):
    with path.open(encoding="utf-8-sig") as source:
        return json.load(source)


def build_report(scores, week4, baseline_scenario, evidence):
    if scores["guideline_version"] != GUIDELINE_VERSION or (
        week4 and week4["guideline_version"] != GUIDELINE_VERSION
    ):
        raise ValueError("Score reports must use the current guideline version")
    scenarios = scores["scenarios"]
    ensemble = scenarios.get("ensemble", {})
    coverage = ensemble.get("coverage", {})
    baseline = {}
    if week4.get("reference_sha256") == scores["reference_sha256"]:
        baseline = week4.get("scenarios", {}).get(baseline_scenario, {})
    criteria = {
        "S1": measure_improvement(
            ensemble, {name: scenarios.get(name, {}) for name in MODELS},
            fraction(evidence, "relative_improvement_target", 0.10),
        ),
        "S2": measure_der(ensemble, baseline),
        "S3": measure_hallucination(coverage, ensemble.get("speaker_recordings_complete")),
        "S4": measure_consistency(coverage),
        "S5": measure_offline(evidence.get("offline")),
        "S6": measure_time(evidence.get("review", []), 600, fraction(evidence, "review_ratio_target", 3), "review"),
        "S7": measure_time(evidence.get("throughput", []), 3600, fraction(evidence, "throughput_ratio_target", 1),
                           "end-to-end processing", require_gpu=True),
    }
    statuses = {row["status"] for row in criteria.values()}
    confirmed = evidence.get("targets_confirmed") is True
    decision = "pending"
    if "fail" in statuses and (confirmed or any(criteria[key]["status"] == "fail" for key in ("S2", "S3", "S4", "S5"))):
        decision = "no-go"
    elif confirmed and statuses == {"pass"}:
        decision = "go"
    return {**scores, "criteria": criteria, "decision": decision, "targets_confirmed": confirmed}
