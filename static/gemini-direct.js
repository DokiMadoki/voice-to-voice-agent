/* Direct browser-to-Gemini Live API client for 100% static hosting (GitHub Pages / any website). */

import {
  SYSTEM_PROMPT,
  TOOL_DECLARATIONS_JSON,
  executeTool,
  getDashboardSnapshot,
} from "./support-tools.js";

export const FALLBACK_LIVE_MODELS = [
  "gemini-3.8-live",
  "gemini-3.1-flash-live-preview",
  "gemini-2.5-flash-native-audio-latest",
  "gemini-2.5-flash-native-audio-preview-12-2025",
];

const EXCLUDED_MODEL_TOKENS = ["genie", "robotics", "translate", "transcribe"];

function modelSortRank(name) {
  const lower = name.toLowerCase();
  if (lower === "gemini-3.8-live") return [0, lower];
  if (lower.includes("3.1-flash-live") || (lower.includes("live") && !lower.includes("thinking") && !lower.includes("2.0"))) {
    return [1, lower];
  }
  if (lower.includes("native-audio") && lower.includes("latest")) return [2, lower];
  if (lower.includes("native-audio")) return [3, lower];
  return [4, lower];
}

export function filterAndSortLiveModels(names) {
  const filtered = Array.from(
    new Set(
      names.filter((n) => n && !EXCLUDED_MODEL_TOKENS.some((tok) => n.toLowerCase().includes(tok)))
    )
  );
  return filtered.sort((a, b) => {
    const [ra, la] = modelSortRank(a);
    const [rb, lb] = modelSortRank(b);
    return ra !== rb ? ra - rb : la.localeCompare(lb);
  });
}

export async function discoverLiveModelsDirect(apiKey) {
  if (!apiKey) return [...FALLBACK_LIVE_MODELS];
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    if (!res.ok) return [...FALLBACK_LIVE_MODELS];
    const data = await res.json();
    const rawNames = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("bidiGenerateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter(Boolean);
    const sorted = filterAndSortLiveModels(rawNames);
    return sorted.length ? sorted : [...FALLBACK_LIVE_MODELS];
  } catch {
    return [...FALLBACK_LIVE_MODELS];
  }
}

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export class DirectGeminiSession {
  constructor({ apiKey, model, voice, callbacks }) {
    this.apiKey = apiKey;
    this.model = String(model || FALLBACK_LIVE_MODELS[0]).replace(/^models\//, "");
    this.voice = voice || "Aoede";
    this.callbacks = callbacks || {};
    this.ws = null;
    this.ready = false;
    this.msgQueue = Promise.resolve();
  }

  connect() {
    const wsUrl =
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent" +
      `?key=${encodeURIComponent(this.apiKey)}`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      const lower = this.model.toLowerCase();
      const generationConfig = {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: this.voice,
            },
          },
        },
      };
      if (lower.includes("2.5") && lower.includes("native-audio")) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }

      ws.send(
        JSON.stringify({
          setup: {
            model: `models/${this.model}`,
            generationConfig,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: false,
                startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
                endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
                prefixPaddingMs: 20,
                silenceDurationMs: 250,
              },
            },
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            tools: [{ functionDeclarations: TOOL_DECLARATIONS_JSON }],
          },
        })
      );
    };

    ws.onmessage = (event) => {
      // Preserve strict FIFO ordering even when incoming frames arrive as Blobs
      this.msgQueue = this.msgQueue
        .then(async () => {
          const raw = event.data instanceof Blob ? await event.data.text() : event.data;
          if (!raw) return;
          this._handleMessage(JSON.parse(raw));
        })
        .catch((err) => {
          this.callbacks.onError?.(err.message || String(err));
        });
    };

    ws.onerror = () => {
      this.callbacks.onError?.("Direct Gemini WebSocket error. Verify your API key and network.");
    };

    ws.onclose = (event) => {
      this.ready = false;
      this.callbacks.onClose?.(event);
    };
  }

  _handleMessage(msg) {
    if (msg.error) {
      this.callbacks.onError?.(msg.error.message || JSON.stringify(msg.error));
      return;
    }

    if (msg.setupComplete && !this.ready) {
      this.ready = true;
      this.callbacks.onReady?.();
      this.sendText(
        "[System: Call connected. Greet the caller warmly in one brief sentence as Aria from Technical Support and ask how you can help.]"
      );
      return;
    }

    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) {
        this.callbacks.onInterrupted?.();
      }
      if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data) {
            const pcmBuffer = base64ToArrayBuffer(part.inlineData.data);
            this.callbacks.onAudio?.(pcmBuffer);
          }
        }
      }
      if (sc.inputTranscription?.text) {
        this.callbacks.onTranscript?.("user", sc.inputTranscription.text);
      }
      if (sc.outputTranscription?.text) {
        this.callbacks.onTranscript?.("agent", sc.outputTranscription.text);
      }
      if (sc.turnComplete) {
        this.callbacks.onTurnComplete?.();
      }
    }

    if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
      const functionResponses = [];
      for (const fc of msg.toolCall.functionCalls) {
        const args = fc.args || {};
        this.callbacks.onToolStart?.(fc.id, fc.name, args);
        const t0 = performance.now();
        const result = executeTool(fc.name, args);
        const durationMs = Math.round((performance.now() - t0) * 10) / 10;
        this.callbacks.onToolEnd?.(fc.id, fc.name, args, result, durationMs, getDashboardSnapshot());
        functionResponses.push({
          id: fc.id,
          name: fc.name,
          response: { result },
        });
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
      }
    }
  }

  sendPcm(arrayBuffer) {
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.ws.bufferedAmount >= 16384) return;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            mimeType: "audio/pcm;rate=16000",
            data: arrayBufferToBase64(arrayBuffer),
          },
        },
      })
    );
  }

  sendText(text) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ realtimeInput: { text: String(text) } }));
  }

  sendAudioStreamEnd() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }

  close() {
    this.ready = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
    this.ws = null;
  }
}
