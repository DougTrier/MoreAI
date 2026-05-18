# More AI Calibration Governance
*Immutable Rules for Model Scoring & Trust Evaluation*

## Pack Versioning Rules
Calibration packs are **immutable** once deployed. A calibration pack defines a specific set of prompts, expected outputs, and scoring strategies. 
To modify any task, prompt, or expectation, you must bump the pack version. Old scores remain tied to their original calibration version.

## Score Provenance Requirements
Every recorded calibration score must maintain an unbroken chain of provenance. The following fields are mandatory on every result row:
- `calibration_version`: The version of the pack used.
- `task_id`: The exact identifier of the task evaluated.
- `scoring_strategy`: The mechanism used to grade the output (e.g., `schema_validate`, `exact_match`).
- `scorer_version`: The version of the scoring engine logic.

## Retention Policy
By default, raw artifact data (prompts and model outputs) for calibration runs are retained for 30 days. After 30 days, only the cryptographic hash of the input and output is retained, unless the user explicitly opts in to keep raw artifacts indefinitely.

## The Dual-Scoring Rule
**"Never score a model without also scoring the task."**
A calibration run evaluates the model's performance, but it also tests the robustness of the prompt and scoring strategy. Any systemic failure of a task across highly capable models indicates a flaw in the calibration task itself, not the models.

## Trust Level Definitions
Models are assigned one of three trust levels based on their calibration status:
- `catalog_priors_only`: No measured calibration data exists. Selection ranking relies entirely on baseline API catalog heuristics.
- `smoke_calibrated`: The model has successfully completed the v1 smoke calibration suite (8 core tasks) with passing marks. It has basic behavioral verification.
- `measured`: The model has undergone extensive, full-spectrum calibration across all domains. (Future tier)

## Decay Weight Schedule
Calibration scores are time-weighted so that stale measurements are down-weighted rather than deleted. The scoring view applies these weights to all `calibration_results` rows:

| Age of run_timestamp | Weight |
|---|---|
| < 7 days | 1.0 |
| 7 – 30 days | 0.8 |
| 30 – 90 days | 0.5 |
| > 90 days | 0.2 |

The `decay_weighted_score` is the primary number displayed in all scorecard views. The `raw_avg_score` is available only in detail drilldown. A model with high `decay_weighted_score` but low `run_count` will show low confidence (○) to signal that the score is not yet reliable.

## Blended Role Score Formula
When ranking swarm candidate models for a given role, the engine blends catalog priors with measured calibration data. This ensures cold-start models are not penalized and that a single noisy smoke run cannot immediately dominate model selection:

```
final_role_score = (catalog_prior_score × prior_weight) + (decay_weighted_score × confidence_weight)

Where:
  confidence_weight = CASE confidence
                        WHEN 'high'   THEN 0.85  -- ≥ 25 runs
                        WHEN 'medium' THEN 0.60  -- 5 – 24 runs
                        WHEN 'low'    THEN 0.30  -- < 5 runs
                        ELSE 0.0                 -- no measured data
                      END
  prior_weight      = 1.0 - confidence_weight
  catalog_prior_score = derived from api_catalog performance_rank (normalized 0–100)
```

As `run_count` grows, `confidence_weight` rises and measured data progressively dominates catalog priors. It never replaces priors instantly — a single smoke run (low confidence, weight 0.30) still leaves 70% weight on catalog priors. This protects against early-measurement noise and abrupt ranking changes.

## Strict Mode
Strict mode is reserved for environments requiring cryptographically verifiable audit chains of all model behavior. When strict mode is enabled, every calibration run is digitally signed, and any failure immediately quarantines the model from any execution path. (Note: Strict mode is not shipped in v1).
