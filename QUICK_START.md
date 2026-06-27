# Quick Start — More AI by Trier OS

**Time to first prompt: under 5 minutes.**

---

## 1. Install and Launch

Download the installer from [GitHub Releases](https://github.com/DougTrier/MoreAI/releases) and run it. On first launch the app initializes your local database and governance defaults automatically — no configuration required.

---

## 2. Add an AI Model

Go to **Platform → AI Models → + Add Model** and choose your provider:

| Provider | What you need |
|---|---|
| **OpenAI / Anthropic / DeepSeek / Groq / etc.** | API key from the provider's dashboard |
| **Google (Gemini)** | API key from [aistudio.google.com](https://aistudio.google.com) |
| **Ollama (local, free)** | [Ollama](https://ollama.com) installed and running — default endpoint `http://127.0.0.1:11434` |
| **LM Studio / vLLM / llama.cpp** | Local server endpoint URL |
| **BitNet** | Use the built-in BitNet browser — downloads and starts the engine automatically |
| **OpenRouter** | Go to **Platform → OpenRouter**, save your key, sync the catalog, add models from there |
| **Bridge Agent (P2P)** | Remote node IP, TLS fingerprint, and bearer token from your bridge node operator |

Click **Test Connection** to verify before saving. Once a model is added, selecting it anywhere in the app will automatically start its backing server if it isn't already running.

---

## 3. Start a Conversation

1. Click **Chat** in the top navigation.
2. Use the model selector to choose which model(s) to use.
3. Type your prompt and press **Send** (or `Ctrl+Enter`).

**Tip:** Select multiple models simultaneously to query them all in parallel and compare responses side by side.

---

## 4. Ask DugBee Anything

Click the microphone button or press `Ctrl+Shift+B` to talk to DugBee — the built-in AI assistant. DugBee can:

- Navigate to any workspace by voice ("take me to Music Studio")
- Answer questions about the weather, time, math, and local info
- Control app features hands-free while you work

---

## 5. Explore the Workspaces

| Goal | Workspace |
|---|---|
| Write and run code with AI | **Build → IDE** |
| Run multiple models in parallel | **Build → Swarm Mode** |
| Build a repeatable AI pipeline | **Build → Skill Builder** |
| Generate music locally | **Create → Music Studio** |
| Clone or convert a voice | **Create → Voice Studio** |
| Extract fields from documents | **Create → Doc Extractor** |
| Search your own documents with AI | **Grow → Knowledge Base** |
| Translate text or live meetings | **Grow → Translation** |
| Schedule recurring AI jobs | **Build → Scheduler** |
| Calibrate which models perform best | **AI Colosseum** |
| Check token usage and costs | **Platform → Metrics** |
| Read the full user guide | **Platform → Manual** |

---

## 6. Governance (What It Is and What to Expect)

More AI runs a governance check before every execution — this is intentional and by design:

- **Policy gate** — validates data boundaries, model trust levels, and budget caps before each run
- **No silent failures** — if execution is blocked, the UI shows exactly which policy triggered and what to fix
- **Audit trail** — every agentic decision is recorded in a SHA-256 hash chain; view it in **Settings → Audit Chain**

To review or adjust governance settings: **Settings → Governance**.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `GOVERNANCE_BLOCKED` | Governance policy files malformed or missing | **Settings → Governance → Repair** |
| `ANTIGRAVITY_COMPLIANCE_FAILED` | Governance file modified or missing | Restore `MoreAI Governance.md` from Settings |
| Model shows red dot | Health probe failed — deprecated model or key lacks access | **AI Models → Edit → Test Connection** |
| "Connection refused" on local model | Server not running | Re-select the model — the app will start the server automatically |
| First music/voice generation is slow | Model weights downloading on first use | Wait for the download to complete; subsequent runs are instant |

---

## Next Steps

- **[README.md](README.md)** — Full feature overview and tech stack
- **[INSTALL.md](INSTALL.md)** — Bridge Agent setup, build from source, database locations
- **Manual** (in-app) — 58-chapter guide covering every workspace in detail, available in 11 languages
