# Fallback Acceptance Criteria

Last updated: June 21, 2026

Every major failure path must answer three questions in the UI or diagnostics:

1. What failed.
2. What still works.
3. What to do next.

## Product Surfaces

| Surface | Failure | Required fallback |
|---|---|---|
| API key save | `keys.db`, DPAPI, or encryption verification fails | Say API key storage is unavailable or verify-after-write failed; confirm provider scans are optional; direct the user to Database Health and AV/EDR recovery. |
| Add Model scan | 10013, DNS block, TLS interception, timeout, provider auth, or rate limit | Keep the saved key result separate; say the scan failed for the provider/domain; explain the key may still be saved; offer allowlisting or retry. |
| Provider/model route | Missing key, degraded key store, missing model, unavailable model, provider outage | Say which provider/model failed; keep local DugBee and local models available; route to key setup, model setup, or another configured model. |
| DugBee local skills | No provider key, no network, Safe Mode enabled | Local questions, math, timers, app-name, spelling, navigation guidance, and database health answers must still work. |
| DugBee weather/news/distance/radar | Weather provider, news feed, geocoder, radar, DNS, TLS, timeout, or policy block fails | Name the external capability/provider; keep local DugBee available; ask for explicit location if needed; suggest allowlisting documented domains. |
| DugBee OS launch | Shell, Registry Editor, MMC, remote desktop, unknown executable, or Safe Mode | Block or confirm based on risk; explain AV/EDR safety; keep DugBee chat and local diagnostics available; ask the user to open high-risk tools manually if blocked. |
| DugBee TTS | Bee TTS sidecar down, unusable audio, timeout, or browser speech unavailable | Keep text response visible; use Web Speech fallback when available; never leave DugBee stuck speaking/thinking; show the active TTS engine in diagnostics. |
| Python sidecar | Sidecar down, auth token mismatch, package/runtime missing, port blocked | Keep unrelated app areas usable; show sidecar/runtime health; offer repair/restart or bundled runtime recovery. |
| Local runtime | Ollama/BitNet/image/music runtime missing, stopped, or unsupported | Show setup/repair action; hide unsupported models from primary selectors; keep hosted providers and non-model work available. |
| Database health | WAL/SHM blocked, readonly file, corruption, active recovery DB, empty key recovery | Show Database Health details; preserve recovery file; warn about AV quarantine; avoid treating an empty recovery DB as success after previous key rows. |
| Offline install | Missing bundled Python runtime/wheels or required resource | Report missing dependency truthfully; avoid pip/network install in production; fail release evidence until installer is rebuilt. |
| Diagnostics export | Diagnostic write fails or app-data path unavailable | Say diagnostics export failed; keep UI usable; ask support/admin to check app-data directory permissions and AV policy. |

## Evidence Rules

- A fallback is not accepted if it only shows a generic error.
- A fallback is not accepted if it deletes, disables, or hides a saved key because an optional scan failed.
- A fallback is not accepted if DugBee remains in `thinking`, `speaking`, or `fetching` after failure, route change, or Stop Speaking.
- A fallback is not accepted if diagnostics include raw API keys, private prompts, local document contents, or environment secrets.
- Manual evidence is required for live audio devices, Bitdefender/Windows Security behavior, and clean-machine offline install.
