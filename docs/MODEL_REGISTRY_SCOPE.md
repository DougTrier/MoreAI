# More AI Model Registry Scope

## Goal

More AI needs a first-class model intelligence registry that can answer:

- What models exist?
- Who created them?
- Where did the facts come from?
- What can they do?
- Which runtime/artifact/tag/quant is usable on this computer?
- Which capabilities are source-reported, unknown, or More AI certified?
- Which models should be hidden, warned, replaced, or recommended?

The current registry baseline is treated as complete for the model set available at release. The refresh system remains ongoing maintenance for newly released models, tags, licenses, files, context limits, and tool-call claims after release.

## Complete Means

A registry record is complete only when it separates these layers:

- Canonical model identity: creator, family, model slug, release date, modality, architecture, parameter count, training notes when public.
- Source observations: Ollama, Hugging Face, LM Studio, GitHub releases, BitNet sources, OpenRouter, vendor APIs, and More AI curated fallback.
- Artifact facts: runtime target, file format, quant/tag, download URL, source page, size, checksum, context window, RAM/VRAM/disk requirements.
- Capability facts: chat, code in chat, refactor, structured JSON, native tool calling, multi-tool calling, guarded fallback, agent loop, planning, repository audit, documents, vision, image, audio, voice, video, RAG, long context, and swarm participation.
- Evidence/provenance: official claim, provider API, model card, README, release notes, runtime metadata, More AI certification, operator observation, or inferred pattern.
- Freshness: source missing, model missing, file missing, version changed, license changed, checksum changed, deprecated, or current.
- Certification: exact runtime/model/tag/quant probes with hardware profile, prompt set version, pass/fail/warning/blocked result, and evidence JSON.

## Source Policy

Use official APIs and published metadata first. Do not depend on brittle HTML scraping when an API, model card, release manifest, or local runtime endpoint can provide the fact. Respect source terms, rate limits, robots guidance, ETags, and authentication requirements. Store unknown facts as unknown.

## Database Shape

The normalized execution catalog remains:

- `model_definitions`
- `model_offerings`
- `model_aliases`
- `model_capability_facts`
- `model_limit_facts`
- `model_price_facts`

The broad registry layer added in migration `0316_model_registry_source_coverage.sql` captures:

- `model_registry_sources`
- `model_registry_source_runs`
- `model_registry_source_models`
- `model_registry_source_aliases`
- `model_registry_artifacts`
- `model_registry_capability_dimensions`
- `model_registry_capability_observations`
- `model_registry_certification_plans`

The local exact-route evidence layer remains:

- `local_model_profiles`
- `local_model_capability_facts`
- `local_model_runtime_certifications`
- `local_model_registry_refresh_runs`

## Completion Boundary

The two model-registry checklist items in `01 06232026 DugBee Task.md` are closed by scope decision. The shipped registry is the current-model baseline, and newly released models or source changes are handled through maintenance syncs.

Completion no longer requires proving every model/runtime/version/quant/tag route. The maintained boundary is:

- Source jobs keep ingesting the agreed source list as maintenance.
- Coverage reports track models/artifacts/facts per source, including newly synced entries.
- Alias normalization works across provider names, Hugging Face repos, Ollama tags, LM Studio names, GitHub releases, and More AI curated IDs.
- Capability facts are either More AI tested, source-reported with provenance, reviewed, inferred, unknown, or unsupported.
- IDE-risky capabilities still have exact-route certification rows before being recommended as safe.
- DugBee recommendations come from persisted registry facts and certification results, not one-off heuristics.
