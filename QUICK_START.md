# Quick Start Guide — More AI by Trier OS

**Time to first prompt: 5 minutes.**

---

## 1. Launch the App

Open **More AI by Trier OS**. On first launch the app initializes your local database and governance defaults automatically. No manual setup required.

---

## 2. Add an AI Model

1. Click **AI Models** in the left sidebar.
2. Click **+ Add Model**.
3. Choose your provider and fill in the details:

| Provider type | What you need |
|--------------|---------------|
| **OpenAI / Anthropic / Groq / etc.** | API key from the provider's dashboard |
| **Google (Gemini)** | API key from [aistudio.google.com](https://aistudio.google.com) |
| **Ollama (local)** | Ollama running locally — default endpoint `http://127.0.0.1:11434` |
| **LM Studio / vLLM / llama.cpp** | Local server endpoint URL |
| **OpenRouter** | Go to the **OpenRouter** workspace, save your key, sync the catalog, and add models from there |
| **Bridge Agent (P2P)** | Remote node IP, TLS fingerprint, and bearer token from your bridge node operator |

4. Click **Test Connection** to verify before saving.

---

## 3. Start a Conversation

1. Click **Chat** in the left sidebar.
2. Click the model selector at the top to choose which model(s) to use.
3. Type your prompt and press **Send** (or `Ctrl+Enter`).

**Multi-model:** Select multiple models to query them all simultaneously and compare responses side by side.

---

## 4. Explore the Workspaces

| If you want to… | Go to… |
|-----------------|--------|
| Write and run code with AI | **IDE** |
| Build a repeatable AI workflow | **Pipelines** or **Skill Builder** |
| Run multiple agents in parallel | **Swarm Mode** |
| Generate music locally | **Music Studio** |
| Clone or convert a voice | **Voice Studio** |
| Generate 3D models | **3D Studio** |
| Search your own documents with AI | **Knowledge Base** |
| Translate text or meetings | **Translation** |
| Schedule recurring AI jobs | **Scheduler** |
| Check token usage and costs | **Metrics** |
| Read the full user guide | **Manual** |

---

## 5. Governance (What It Is, What to Expect)

More AI runs a governance check before every execution. This is normal and intentional:

- **Governance gate** — a nonce challenge that confirms you are the authorized operator. Accepted automatically on valid sessions.
- **Policy checks** — data boundary, model trust, and budget policies evaluated before each run. Failures show a clear error banner explaining what was blocked and why.
- **No silent failures** — if something is blocked, the UI tells you exactly which rule triggered and what to fix.

To review or adjust governance settings: go to **Settings → Governance**.

---

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| `GOVERNANCE_BLOCKED` | Governance policy files malformed or missing | Check **Settings → Governance**, click **Repair** |
| `ANTIGRAVITY_COMPLIANCE_FAILED` | Governance file modified or missing | Restore `MoreAI Governance.md` from Settings |
| `TRUST_POLICY_VIOLATION` | Model blocked by your trust policy | Review model trust settings in **Settings → Governance** |
| Model shows red dot in picker | Health probe failed — model deprecated or key has no access | Click **Check Access** in the model picker, or re-test in **AI Models** |
| Connection test fails | Wrong endpoint URL or API key | Double-check the endpoint and key in **AI Models → Edit** |

---

## Next Steps

- **[README.md](README.md)** — Full feature overview and tech stack
- **[INSTALL.md](INSTALL.md)** — Bridge Agent setup and production installation
- **Manual** (in-app) — 58-chapter guide covering every workspace in detail, available in 11 languages
