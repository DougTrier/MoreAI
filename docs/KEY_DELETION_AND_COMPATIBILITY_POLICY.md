# Key Deletion And Compatibility Policy

Last updated: June 21, 2026

API keys are stored only in `keys.db`. Model rows in `more_ai.db` store references to key rows; they must never store raw key values.

## Key Reference Classes

| Key ref class | Example | Owner | Deletion policy |
|---|---|---|---|
| Per-model legacy ref | model UUID | Single model row | Delete when that one model is deleted. |
| Custom/user-entered ref | custom UUID or legacy custom ref | Single custom model row unless explicitly shared | Delete only when not recognized as a stable provider ref. |
| Stable provider ref | `openrouter_api_key`, `anthropic_api_key` | Provider account/configuration | Delete when the provider is disconnected, not when one catalog model row is removed. |
| Catalog direct ref | `direct_key_openrouter`, `direct_key_anthropic` | Catalog-materialized provider model group | Retain on single model delete; remove when the provider is disconnected or explicitly cleared. |

## Current Implementation Rules

- `delete_model` deletes the per-model UUID key ref.
- `delete_model` retains shared stable provider refs such as `openrouter_api_key` and `direct_key_openrouter`.
- `delete_model` deletes non-stable legacy custom refs when they are tied to the deleted row.
- Provider disconnect deletes row IDs, row-level refs, canonical provider refs, and catalog direct refs for that provider.
- OpenRouter provider deletion covers both `openrouter_api_key` and `direct_key_openrouter`.

## Legacy Double-Write Removal Plan

`store_model_input_key` historically wrote both a stable provider key ref and a model UUID key ref for compatibility. That double-write can be removed only after release evidence proves:

1. Catalog models use stable `direct_key_{provider_type}` refs.
2. Provider disconnect removes both canonical and direct stable refs.
3. Single-model deletion does not remove stable provider refs still needed by other catalog rows.
4. Bulk clear/catalog tombstone paths do not leave orphaned UUID refs.

After that coverage exists, remove the UUID double-write and run a migration/cleanup that:

- Finds UUID-looking key refs with no model row, no provider row, and no catalog reference.
- Creates a redacted cleanup report with counts only.
- Deletes orphaned UUID refs from `keys.db` only after a successful backup or user-approved cleanup path.
- Never deletes `direct_key_*` or `*_api_key` refs unless the owning provider is disconnected.
