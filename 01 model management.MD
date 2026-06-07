# More AI — Model Management
*Owner: Doug Trier / Trier OS*
*Created: 2026-06-07*

---

## The Problem This Document Solves

There are two connected problems with how models are presented today:

1. **OpenRouter bleed** — When a user configures both an OpenRouter API key AND direct provider keys
   (Anthropic, OpenAI, Google, etc.), the same underlying model appears in every list multiple times
   with no clear indication of which route the token will take. A user selecting "Claude 3.5 Sonnet"
   cannot tell whether they are burning tokens at Anthropic's direct price or at OpenRouter's price
   (which includes a markup). This is a real cost and trust problem.

2. **No platform freshness** — Model pricing, context windows, and availability change daily in the
   AI ecosystem. More AI has the OpenRouter daily refresh already running, but direct provider pricing
   is static. Models get sunset without warning. Users discover broken integrations after the fact.

---

## What Exists Today (Don't Rebuild These)

| Capability | Location | Status |
|-----------|----------|--------|
| `provider_type` field on every model | `src/types/models.ts` | ✅ Exists |
| `source_class` field (online_api, local_llm, etc.) | `src/types/models.ts` | ✅ Exists |
| `api_key_ref` field — identifies which key is used | `src/types/models.ts` | ✅ Exists |
| `getApiSourceLabel()` — returns 'OpenRouter' for OR models | `ChatWorkspace.tsx:106` | ✅ Exists, inconsistently applied |
| `PROVIDER_LABELS` map — human-readable provider names | `src/types/models.ts:54` | ✅ Exists |
| OpenRouter daily pricing refresh | lib.rs startup + `refresh_openrouter_pricing_pool` | ✅ Runs at startup |
| `selection_status` field — supports `deprecated` state | models.rs | ✅ Exists |
| `input_cost_per_mtok`, `output_cost_per_mtok` fields | models.rs | ✅ Exists |
| `max_context_tokens` field | models.rs | ✅ Exists |
| `api_catalog` — 27 curated gateway models | `api_catalog.rs` | ✅ Seeded at startup |
| `run_daily_probe_if_due` | lib.rs | ✅ Runs |

---

## Problem 1 — Provider Source Clarity

### The Bleed In Detail

When a user has both `openrouter_api_key` AND `anthropic_api_key` configured, the model picker shows:

```
Claude 3.5 Sonnet          ← provider_type: openrouter (routes via OR, markup applies)
Claude 3.5 Sonnet          ← provider_type: anthropic  (routes direct, Anthropic pricing)
```

Both appear with the same display name. The user has no idea which is which. They may be paying
OpenRouter's markup on every call when they have a direct Anthropic key configured.

### The Fix — Three Parts

#### Fix 1-A: Consistent Routing Badge on Every Model Entry

Every model shown in any picker (Chat, IDE, Voice, Settings, Catalog) must display a routing badge
that makes the token path unambiguous:

| Model | Badge to show |
|-------|--------------|
| Route via OpenRouter API key | `OpenRouter` (orange/amber) |
| Route via direct Anthropic key | `Anthropic` (purple) |
| Route via direct OpenAI key | `OpenAI` (green) |
| Route via direct Google key | `Google` (blue) |
| Route via direct DeepSeek key | `DeepSeek` (teal) |
| Route via direct Groq key | `Groq` |
| Local (Ollama, BitNet, llama.cpp) | `Local` (grey/green) |
| P2P peer | `Peer` |

The routing badge answers one question: **"Where do my tokens go?"**

`getApiSourceLabel()` in `ChatWorkspace.tsx:106` already returns the right value — it just isn't
applied in every model list. The task is to make this consistent everywhere, not to rebuild the logic.

#### Fix 1-B: Visual Separation in Model Pickers

Model pickers in Chat, IDE model bar, and Voice should group models by routing source with clear
section headers:

```
──── Local ────────────────────────
  llama 3.2 3B instruct  [Local/Ollama]
  Phi-3 Mini             [Local/BitNet]

──── Anthropic Direct ─────────────
  Claude 4 Sonnet        [Anthropic]   $3.00/$15.00 / M tok
  Claude 3.5 Haiku       [Anthropic]   $0.80/$4.00 / M tok

──── OpenAI Direct ────────────────
  GPT-4o                 [OpenAI]      $2.50/$10.00 / M tok
  GPT-4o mini            [OpenAI]      $0.15/$0.60 / M tok

──── OpenRouter ───────────────────
  Claude 4 Sonnet        [OpenRouter]  $3.30/$16.50 / M tok  ← markup applied
  GPT-4o                 [OpenRouter]  $2.75/$11.00 / M tok  ← markup applied
```

Note: if a user has both direct Anthropic AND OpenRouter configured, Claude appears in both sections
with different prices. This is correct and desirable — the user can explicitly choose the route.

#### Fix 1-C: Routing Preference Setting

Add a user preference per provider: **"Prefer direct key over OpenRouter when both are available"**
(default: ON). When this is enabled:

- The same underlying model via direct key sorts above the OpenRouter route
- A subtle "Direct preferred" indicator in the section header
- User can override per-session by explicitly picking the OpenRouter variant

This prevents accidental OpenRouter usage when a cheaper direct key is configured.

---

## Problem 2 — Pricing and Context Freshness

### Current State

- **OpenRouter models**: daily refresh at startup already pulls current pricing and context windows
  from `api.openrouter.ai/api/v1/models`. This covers ~350 models. ✅ Working.
- **Direct provider models** (Anthropic, OpenAI, Google, etc.): pricing is set at model creation
  time and never automatically updated. Prices drift silently. ❌ Gap.
- **Sunset/deprecation**: no `sunset_date` field exists. Users discover retired models when API
  calls start failing. ❌ Gap.

### Fix 2-A: Add `sunset_date` to the Model Schema

One migration. One nullable field. Zero operational overhead unless set.

```sql
ALTER TABLE models ADD COLUMN sunset_date TEXT;        -- ISO date, nullable
ALTER TABLE models ADD COLUMN replacement_model_id TEXT; -- FK to models.id, nullable
ALTER TABLE models ADD COLUMN provider_changelog TEXT;  -- last known provider note
```

When `sunset_date` is set and within 60 days:
- Show a warning badge on the model in all pickers: `⚠ Retiring June 30`
- If `replacement_model_id` is set, show: `→ Recommended: Claude 4 Sonnet`

### Fix 2-B: Proactive Sunset Toast

On app startup, after the daily probe runs: if any user-configured model has `sunset_date` within
60 days, emit a toast notification:

```
⚠ Claude 3 Opus is being retired June 30, 2026.

Recommended replacement: Claude 4 Sonnet
  Context: same (200K)
  Cost: ~20% lower
  Reasoning: stronger

[Switch now]  [Remind me later]  [Dismiss]
```

"Switch now" opens the model in Settings and pre-fills the replacement.

### Fix 2-C: Direct Provider Pricing Refresh (Manual Maintenance)

OpenRouter's API returns live pricing. Direct provider pricing must be curated because Anthropic,
OpenAI, and Google do not expose a machine-readable pricing API.

**Operational workflow:**
- A curated `provider_pricing.json` in `src-tauri/resources/` — updated per release
- Contents: `{ provider_type, model_name, input_cost_per_mtok, output_cost_per_mtok, max_context_tokens, updated_date }`
- At startup, `patch_model_pricing()` (already exists in models.rs) applies these to matching records
- When a direct provider changes pricing: update `provider_pricing.json` and ship a patch
- Price freshness label: show "Prices as of [date]" in Settings → Model Registry for direct providers

### Fix 2-D: Significant Change Notification

When the OpenRouter daily refresh detects a significant change in a model the user has configured:

- Price drops > 30%: "GPT-4o price dropped 50% — you're now paying $1.25/$5.00 per M tokens"
- Context window increase > 50%: "Claude 4 Sonnet context window increased to 500K"
- Model disappears from OpenRouter feed: mark as `selection_status: 'unavailable'`, notify user

---

## Problem 3 — Catalog Strategy

### Current State

- 27 curated models in `api_catalog` (gateway models with `offering_id`)
- 350+ models available via OpenRouter, shown in the model picker
- Non-technical users see a wall of model names they don't understand

### Fix 3-A: Tiered Model Presentation

Show models in three tiers, not a flat list:

**Tier 1 — Recommended** (6-10 models max)
- Best-in-class per use case: best for chat, best for code, best for speed, best local
- Changes slowly (quarterly)
- These are the models COE/EasySwarm recommends
- Shown at the top of every picker with a `★ Recommended` badge

**Tier 2 — Advanced** (everything else configured by the user)
- All models the user has explicitly added or that came from provider auto-detect
- Shown below Recommended with clear routing badges
- Not hidden — power users can access everything

**Tier 3 — Browse Catalog** (full OpenRouter + provider catalogs)
- Accessed via "Browse all models →" in the picker footer
- Opens the full Catalog workspace
- Not shown inline in pickers by default

### Fix 3-B: Use Case Tags on Models

Add `use_case_tags` to the model record (array of strings):
- `chat`, `code`, `reasoning`, `fast`, `vision`, `long-context`, `local`, `cheap`
- Shown as small chips in the picker
- Used by COE/EasySwarm for model selection routing

---

## Routing Badge Implementation Notes

The `getApiSourceLabel()` function at `ChatWorkspace.tsx:106` already returns the correct label:

```typescript
function getApiSourceLabel(model: ModelRecord): string {
  if (model.api_key_ref === 'openrouter_api_key') return 'OpenRouter';
  return PROVIDER_LABELS[model.provider_type] ?? 'API';
}
```

This is the authoritative implementation. The task is to:
1. Move it to `src/types/models.ts` so it's available everywhere (not just ChatWorkspace)
2. Apply it consistently in every model list: Chat picker, IDE model bar, Voice model bar,
   Settings model registry, Catalog, EasySwarm, and any future pickers
3. Style the badge consistently: define CSS classes per provider in `App.css`

---

## Build Order

These are independent and can be done in any order, but this sequence gives the most user-visible
value earliest:

| Step | Task | Value | Effort |
|------|------|-------|--------|
| 1 | Move `getApiSourceLabel()` to `src/types/models.ts` | Foundation | 15 min |
| 2 | Apply routing badge consistently in all pickers (Chat, IDE, Voice) | Fixes the bleed immediately | 2-3 hrs |
| 3 | Add visual grouping by routing source in pickers | Clarity | 1-2 hrs |
| 4 | Add routing preference setting (prefer direct over OpenRouter) | Cost savings | 1 hr |
| 5 | Add `sunset_date` + `replacement_model_id` migration | Schema | 15 min |
| 6 | Add sunset toast notification at startup | Trust | 1 hr |
| 7 | Add `provider_pricing.json` and apply on startup | Freshness | 1 hr |
| 8 | Add significant-change notifications from OpenRouter refresh | Freshness | 1 hr |
| 9 | Tiered model presentation (Recommended / Advanced / Browse) | Non-technical UX | 2-3 hrs |
| 10 | `use_case_tags` field + chips in pickers | Discovery | 1 hr |

Total estimated effort: ~14 hours of focused work.

---

## What NOT to Build (Scope Guard)

- **Custom model training or fine-tuning** — not a catalog problem
- **Model benchmarking within the catalog** — that's Colosseum's job
- **A new provider API aggregation layer** — OpenRouter already does this
- **Web scraping provider pricing pages** — unmaintainable; use `provider_pricing.json` instead
- **Automatic provider key rotation** — security/secrets management, separate concern
- **Building a model marketplace** — Phase 20+ territory

---

## Success Criteria

**For the bleed fix:** Open the Chat model picker with both OpenRouter and direct Anthropic keys
configured. Every Claude model shows its routing badge clearly. The user can immediately tell which
one bills to their Anthropic key vs. their OpenRouter key. No guessing required.

**For freshness:** A model the user is actively using gets sunset by its provider. More AI shows a
warning at least 30 days before the retirement date and suggests a replacement. The user never
discovers a broken integration by accident.

**For catalog UX:** A non-technical user opens the model picker and sees 6-8 clearly labeled
recommended models at the top. They pick one, it works. They don't need to understand OpenRouter,
provider types, or context windows to make a good choice.

---

*"The user should never have to understand OpenRouter vs. direct routing to make a good model choice.
That's information More AI should surface transparently — or handle automatically."*
