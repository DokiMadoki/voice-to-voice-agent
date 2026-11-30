# Voice Support Demo — Native Voice-to-Voice SaaS Troubleshooting PoC ($0 Budget)

A real-time, native **voice-to-voice** customer support agent powered by the **Gemini Live API** and browser **Web Audio `AudioWorklet`**. Unlike a traditional `Voice -> STT -> LLM -> TTS` cascade, audio streams directly to and from the model with sub-second latency and instant barge-in (interruption) support.

Works in **dual mode**:
- **100% Static Mode (GitHub Pages / Your Existing Website):** Connects directly from the browser to Gemini Live over `wss://` with client-side tool execution — **\$0 hosting, no backend server needed**.
- **Local Backend Mode (`run_demo.bat`):** FastAPI WebSocket relay keeping your API key in `.env`.

---

## Option A: Deploy to GitHub Pages or Your Existing Website (\$0)

1. Push this repository to GitHub (never commit `.env` — `.gitignore` already excludes it).
2. In your GitHub repo, open **Settings -> Pages -> Source** and select **GitHub Actions**.
   - The included [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) automatically publishes `static/` over HTTPS.
   - **Already have a website on GitHub Pages?** Deploying this repo mounts it automatically at `https://yourdomain.com/<repo-name>/`, or you can copy the `static/` folder into any subfolder of your existing website repository.

### Sending a Zero-Setup Link to Your Boss
1. Open your live HTTPS URL and click **API Key Setup**.
2. Paste your free [Google AI Studio API key](https://aistudio.google.com/apikey) (created on a default project with **no billing linked** so it stays **\$0**).
3. Click **Copy Boss Invite Link**.
   - This creates a URL ending in `#key=...`. URL hash fragments are **never sent to GitHub servers**, and the page immediately strips `#key=...` from the address bar and hides the key button so your boss just clicks **Start Voice Call**.
4. *(Optional extra lock)* In Google Cloud Console -> **Credentials**, you can restrict that API key by **HTTP referrers** to your exact website domain (`https://yourdomain.com/*`).

---

## Option B: Run Locally (`run_demo.bat`)

Double-click `run_demo.bat`, or run:

```cmd
.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Open **http://127.0.0.1:8000** in Chrome or Edge, click **API Key Setup**, paste your free AI Studio key, and click **Start Voice Call**.
