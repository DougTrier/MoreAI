# DugBee Request State Machine

Last updated: June 21, 2026

This is the target contract for DugBee turns. It is used to guide implementation, tests, and live acceptance. A turn must never be left in a permanent `thinking`, `fetching`, or `speaking` state after success, failure, route change, or user cancellation.

## States

| State | Meaning | Required exit |
|---|---|---|
| `input_received` | User submitted text or voice transcript. | `intent_classified` or `failed`. |
| `intent_classified` | DugBee selected local skill, live context tool, app navigation, OS action, or model route. | `skill_selected`, `model_selected`, `external_action_pending`, or `failed`. |
| `skill_selected` | Local/offline skill can answer without provider/network. | `response_produced` or `failed`. |
| `model_selected` | A local, API, bridge, or peer model route was selected. | `response_produced`, `fallback_selected`, or `failed`. |
| `external_call_started` | Live context, provider scan, provider request, geocoder, weather, news, or radar request started. | `response_produced`, `fallback_selected`, `failed`, or `cancelled`. |
| `external_action_pending` | DugBee is about to navigate or request confirmation for an OS/app action. | `completed`, `cancelled`, or `failed`. |
| `response_produced` | Text response is ready and visible. | `tts_queued` or `completed`. |
| `tts_queued` | Speech is requested. | `speaking`, `completed`, or `failed`. |
| `speaking` | TTS playback is active. | `completed`, `cancelled`, or `failed`. |
| `fallback_selected` | Primary route failed and an actionable fallback was selected. | `response_produced` or `failed`. |
| `completed` | Turn is done. | Terminal. |
| `failed` | Turn failed with a user-visible reason and next step. | Terminal. |
| `cancelled` | User cancelled or superseded the turn. | Terminal. |

## Request Identity

Every production DugBee turn should carry one request ID through:

- UI input event
- intent classification
- skill/model selection
- network/tool call
- visible response
- TTS queue/playback
- log/diagnostic entry

Late responses must update the UI only if their request ID still matches the active turn.

Current frontend implementation creates a request ID at DugBee submit time and persists it on `bee_conversations.request_id` and `bee_event_log.request_id`. The same ID follows Chat handoffs, Chat read-back responses, streaming sentence TTS, direct DugBee launch requests, and `bee_get_response` calls. TTS playback emits request-scoped `tts.started`, `tts.completed`, `tts.fallback`, `tts.failed`, and `tts.stopped` events for diagnostics.

The frontend also keeps a monotonic request sequence for DugBee submissions and ignores stale `bee_get_response` completions after a newer request supersedes them. TTS playback has an independent sequence guard so stale speech completions cannot overwrite the visible state.

## Fallback Requirements

| Failure | Required fallback |
|---|---|
| Missing provider key | Explain which provider needs a key and route to Settings/API key setup. |
| Key-store degraded | Explain API keys cannot be saved/read and route to Database Health. |
| Model unavailable | Offer another configured model or local/offline skill when possible. |
| Network blocked | Preserve saved keys, identify blocked domain/category, and suggest allowlisting. |
| Weather provider down | Say weather is unavailable and preserve local/offline DugBee behavior. |
| Geocoder down | Ask for a more specific origin/destination or saved profile. |
| TTS failure | Keep text response visible and label speech fallback or silence. |
| OS action blocked | Explain AV/EDR safety policy and ask the user to open the tool manually if needed. |

## Rapid Request Policy

Default typed DugBee behavior is single-flight: while DugBee is `thinking`, the UI tells the user the current request is still finishing instead of starting a second provider/tool call. Voice barge-in and TTS playback use latest-request-wins sequence guards so interrupted or stale speech cannot overwrite the active answer. Long-running background monitors may use FIFO only when each result is tied to its own notification and cannot overwrite the active conversation turn.

## Acceptance Criteria

Detailed product-surface fallback criteria live in `docs/FALLBACK_ACCEPTANCE_CRITERIA.md`. A fallback is not accepted if it only shows a generic error, deletes a saved key because an optional scan failed, or leaves DugBee stuck in `thinking`, `speaking`, or `fetching`.

## Open Evidence

The target state machine still needs focused contract tests and live Windows audio evidence before it can be marked fully implemented.
