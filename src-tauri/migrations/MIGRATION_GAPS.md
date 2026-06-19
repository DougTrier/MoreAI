# Migration Gap Registry

**AUDIT-HIGH-015** — This document records all missing migration version numbers.
Git history confirms these were **never created** (no deletion evidence) — they represent
version numbers reserved by cancelled features or skipped during branch merges.

**Status as of 2026-06-18:** 288 migration files are present. The highest applied
migration file is `0311_repair_model_selection_view_v2.sql`, so new migrations
must start at `0312`.

## Gap Summary

| Range | Count | Reason |
|-------|-------|--------|
| 0131–0135 | 5 | Skipped — reserved by removed features during 0130-era development |
| 0183–0189 | 7 | Skipped — reserved during `social_context` / `cli_operator` merge (0182 → 0190) |
| 0226–0232 | 7 | Skipped — reserved during `p2p_cli` integration phase (0225 → 0233) |
| 0234–0237 | 4 | Skipped — reserved during `conductor`/`browser_governance` feature sprint (0233 → 0238) |
| **Total** | **23** | |

No additional gaps were found from `0238_context_packets.sql` through
`0311_repair_model_selection_view_v2.sql`.

## Detail

### Gap 0131–0135 (5 missing)
- Last present: `0130_translation_layer.sql`
- Next present: `0136_role_hash.sql`
- Evidence: No deleted files in git history. Numbers were reserved and never used.
- Impact: None — SQLx applies migrations in sequence; gaps are transparent.

### Gap 0183–0189 (7 missing)
- Last present: `0182_swarm_configurations.sql`
- Next present: `0190_chat_model_quant_variants.sql`
- Evidence: No deleted files in git history. Numbers were reserved and never used.
- Impact: None.

### Gap 0226–0232 (7 missing)
- Last present: `0225_cli_integrations.sql`
- Next present: `0233_cli_simulations.sql`
- Evidence: No deleted files in git history. Numbers were reserved and never used.
- Impact: None.

### Gap 0234–0237 (4 missing)
- Last present: `0233_cli_simulations.sql`
- Next present: `0238_context_packets.sql`
- Evidence: No deleted files in git history. Numbers were reserved and never used.
- Impact: None.

## Removed Feature Table Drops

No new `0312_drop_removed_feature_tables.sql` migration was created for the
2026-06-19 remediation pass because `0283_drop_threed_avatar_game_tables.sql`
already drops `game_assets` and `avatar_jobs` along with the other permanently
removed 3D, game, and avatar tables. Creating a second drop migration would be
redundant and would not improve upgraded-profile safety.

## Invariant

Per CLAUDE.md: **SQLx migrations are immutable.** The applied `_sqlx_migrations` table
is authoritative. Do not backfill the gaps — SQLx tracks applied migrations by version
number and checksum; any inserted migration with a lower version than already-applied
ones would need manual DB intervention to apply in order. Instead, document gaps here
and continue using the next available sequence number for new migrations.

**Next available migration number: 0312**
