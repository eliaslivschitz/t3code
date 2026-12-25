// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-fetch, effecttsgo/global-date -- Shared Gemini Live socket for the live-voice evals.
import * as NodeTimersPromises from "node:timers/promises";
import {
  buildGeminiLiveSetupMessage,
  buildGeminiLiveSocketUrl,
} from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import { defaultLivePreferences } from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";
import type { LiveThreadState } from "../../packages/client-runtime/src/voice-input/liveThreadFeed.ts";

const MIME = "audio/pcm;rate=16000";
const RATES = {
  textIn: 0.75e-6,
  audioIn: 3e-6,
  textOut: 4.5e-6,
  audioOut: 12e-6,
  thoughts: 4.5e-6,
};

export const runningThread: LiveThreadState = {
  status: "running",
  runId: "run-7",
  userMessageId: "message-7",
  runningFor: 40,
  step: "Ran vp test packages/client-runtime",
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 0,
};

export type ProbeSetup = {
  setup: {
    model: string;
    tools?: { functionDeclarations: Record<string, unknown>[] }[];
    generationConfig?: { thinkingConfig?: { thinkingLevel: string } };
  };
};

export type ToolCall = { t: number; id: string; name: string; args: unknown };

type ProbeSocket = {
  binaryType: string;
  readyState: number;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  addEventListener: (
    type: string,
    listener: (event: { data?: unknown; code?: number; reason?: string }) => void,
    options?: { once?: boolean },
  ) => void;
};

export class GeminiProbe {
  ws: ProbeSocket | null = null;
  private readonly t0 = Date.now();
  setupOk = false;
  closed: { code: number; reason: string } | null = null;
  errors: unknown[] = [];
  usage: unknown[] = [];
  toolCalls: ToolCall[] = [];
  transcripts: { t: number; speaker: "user" | "model"; text: string }[] = [];
  modelAudioAt: number[] = [];
  interruptedAt: number[] = [];
  turnCompleteAt: number[] = [];
  answered = new Set<string>();
  respondedAt: number | null = null;
  handle = "";

  now() {
    return Date.now() - this.t0;
  }

  modelText(start = 0, end = Infinity) {
    return this.transcripts
      .filter((line) => line.speaker === "model" && line.t >= start && line.t < end)
      .map((line) => line.text)
      .join("");
  }

  async open(setup: ProbeSetup) {
    const token = await mintLocked(setup);
    const ws = openSocket(buildGeminiLiveSocketUrl(token));
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      void this.onMessage(event.data);
    });
    ws.addEventListener("close", (event) => {
      this.closed = { code: event.code ?? 0, reason: String(event.reason ?? "") };
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("websocket open timeout")), 15_000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("websocket error before open"));
        },
        { once: true },
      );
    });
    this.send(setup);
  }

  send(value: unknown) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(value));
    return true;
  }

  sendAudio(chunk: Buffer) {
    return this.send({
      realtimeInput: { audio: { mimeType: MIME, data: chunk.toString("base64") } },
    });
  }

  async onMessage(data: unknown) {
    const raw = await textOf(data);
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const t = this.now();
    if (message.error) this.errors.push(message.error);
    if (message.setupComplete) this.setupOk = true;
    const resume = message.sessionResumptionUpdate;
    if (isRecord(resume) && resume.resumable === true && typeof resume.newHandle === "string")
      this.handle = resume.newHandle;
    if (message.usageMetadata) this.usage.push(message.usageMetadata);
    const toolCall = message.toolCall;
    if (isRecord(toolCall) && Array.isArray(toolCall.functionCalls)) {
      for (const call of toolCall.functionCalls) {
        if (!isRecord(call) || typeof call.id !== "string" || typeof call.name !== "string")
          continue;
        this.toolCalls.push({ t, id: call.id, name: call.name, args: call.args ?? null });
      }
    }
    const content = message.serverContent;
    if (!isRecord(content)) return;
    for (const [field, speaker] of [
      ["inputTranscription", "user"],
      ["outputTranscription", "model"],
    ] as const) {
      const transcript = content[field];
      if (isRecord(transcript) && typeof transcript.text === "string" && transcript.text)
        this.transcripts.push({ t, speaker, text: transcript.text });
    }
    if (content.interrupted === true) this.interruptedAt.push(t);
    if (content.turnComplete === true) this.turnCompleteAt.push(t);
    const turn = content.modelTurn;
    const parts = isRecord(turn) && Array.isArray(turn.parts) ? turn.parts : [];
    for (const part of parts) {
      if (!isRecord(part)) continue;
      const inline = part.inlineData;
      if (isRecord(inline) && typeof inline.data === "string" && inline.data.length)
        this.modelAudioAt.push(t);
    }
  }

  respond(response: Record<string, unknown>, scheduling?: string, ids?: string[]) {
    const calls = this.toolCalls.filter(
      (call) => !this.answered.has(call.id) && (!ids || ids.includes(call.id)),
    );
    if (!calls.length) return false;
    const sent = this.send({
      toolResponse: {
        functionResponses: calls.map((call) => ({
          id: call.id,
          name: call.name,
          response,
          ...(scheduling ? { scheduling } : {}),
        })),
      },
    });
    if (!sent) return false;
    this.respondedAt = this.now();
    for (const call of calls) this.answered.add(call.id);
    return true;
  }

  async close() {
    const ws = this.ws;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
      try {
        ws.close(1000, "done");
      } catch {
        // already closing
      }
    }
    await waitUntil(() => this.closed !== null, 4000);
  }
}

export async function mintLocked(setup: ProbeSetup) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const now = Date.now();
  const tools = setup.setup.tools;
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + 15 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      bidiGenerateContentSetup: {
        model: setup.setup.model,
        generationConfig: { responseModalities: ["AUDIO"] },
        ...(tools ? { tools } : {}),
      },
      fieldMask: tools
        ? "model,generationConfig.responseModalities,tools"
        : "model,generationConfig.responseModalities",
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`mint ${res.status} ${text.slice(0, 300)}`);
  const json = JSON.parse(text) as { name?: string };
  if (!json.name) throw new Error("mint response had no token name");
  return json.name;
}

export function productSetup(options: {
  send?: boolean;
  search?: boolean;
  thinking?: "MINIMAL" | "HIGH" | null;
  patience?: "quick" | "balanced";
  language?: string;
  thread?: string;
  visibleThread?: string[];
  feed?: LiveThreadState;
  handle?: string;
}): ProbeSetup {
  const thinking = options.thinking === undefined ? "MINIMAL" : options.thinking;
  const setup = JSON.parse(
    JSON.stringify(
      buildGeminiLiveSetupMessage(
        {
          preferences: {
            ...defaultLivePreferences,
            patience: options.patience ?? "quick",
            language: options.language ?? "",
            instructions: "",
            interruptible: true,
          },
          thread: options.thread ?? "Voice settings refactor",
          visibleThread: options.visibleThread ?? [
            "user: Move the voice settings into one panel and run the client tests.",
            "assistant: Moving the settings now, then I will run the client-runtime tests.",
          ],
          threadFeed: {
            read: () => options.feed ?? runningThread,
            rows: () => [],
            queue: () => [],
            subscribe: () => {},
          },
          allowThreadSearch: options.search === true,
          ...(options.send ? { onSendMessage: async () => {} } : {}),
          onRecord: () => {},
        },
        options.handle,
      ),
    ),
  ) as ProbeSetup;
  if (thinking === null) delete setup.setup.generationConfig?.thinkingConfig;
  else if (setup.setup.generationConfig)
    setup.setup.generationConfig.thinkingConfig = { thinkingLevel: thinking };
  return setup;
}

export function withBehavior(setup: ProbeSetup, behavior?: "BLOCKING" | "NON_BLOCKING") {
  for (const tool of setup.setup.tools ?? []) {
    tool.functionDeclarations = tool.functionDeclarations.map((decl) => {
      const next = { ...decl };
      if (behavior) next.behavior = behavior;
      else delete next.behavior;
      return next;
    });
  }
  return setup;
}

export function onlyTools(setup: ProbeSetup, names: readonly string[]) {
  const declarations = (setup.setup.tools ?? []).flatMap((tool) => tool.functionDeclarations);
  const kept = declarations.filter((decl) => names.includes(String(decl.name)));
  if (kept.length) setup.setup.tools = [{ functionDeclarations: kept }];
  else delete setup.setup.tools;
  return setup;
}

export function speechEndMs(pcm: Buffer) {
  let last = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    if (sample > 800 || sample < -800) last = i / 2;
  }
  return (last / 16000) * 1000;
}

export async function streamPcm(probe: GeminiProbe, pcm: Buffer) {
  const start = probe.now();
  for (let offset = 0; offset < pcm.length && !probe.closed; offset += 3200) {
    const chunk = pcm.subarray(offset, Math.min(pcm.length, offset + 3200));
    if (!probe.sendAudio(chunk)) break;
    await NodeTimersPromises.setTimeout(Math.max(20, Math.round((chunk.length / 3200) * 100)));
  }
  return { start, end: probe.now(), speechEnd: start + speechEndMs(pcm) };
}

export async function streamSilence(probe: GeminiProbe, ms: number) {
  const frames = Math.round(ms / 100);
  const silent = Buffer.alloc(3200);
  for (let i = 0; i < frames && !probe.closed; i++) {
    if (!probe.sendAudio(silent)) break;
    await NodeTimersPromises.setTimeout(100);
  }
}

export async function waitUntil(pred: () => boolean, ms: number) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start >= ms) return false;
    await NodeTimersPromises.setTimeout(100);
  }
  return true;
}

export function costUsd(usage: unknown[]) {
  let usd = 0;
  for (const row of usage) {
    if (!isRecord(row)) continue;
    const prompt = Array.isArray(row.promptTokensDetails) ? row.promptTokensDetails : [];
    const response = Array.isArray(row.responseTokensDetails) ? row.responseTokensDetails : [];
    let text = 0;
    let audio = 0;
    let other = 0;
    for (const detail of prompt) {
      if (!isRecord(detail) || typeof detail.tokenCount !== "number") continue;
      if (detail.modality === "TEXT") text += detail.tokenCount;
      else if (detail.modality === "AUDIO") audio += detail.tokenCount;
      else other += detail.tokenCount;
    }
    if (!prompt.length && typeof row.promptTokenCount === "number") text += row.promptTokenCount;
    let outText = 0;
    let outAudio = 0;
    for (const detail of response) {
      if (!isRecord(detail) || typeof detail.tokenCount !== "number") continue;
      if (detail.modality === "AUDIO") outAudio += detail.tokenCount;
      else outText += detail.tokenCount;
    }
    if (!response.length && typeof row.responseTokenCount === "number")
      outText += row.responseTokenCount;
    const thoughts = typeof row.thoughtsTokenCount === "number" ? row.thoughtsTokenCount : 0;
    usd += text * RATES.textIn + audio * RATES.audioIn + other * RATES.textIn;
    usd += outText * RATES.textOut + outAudio * RATES.audioOut + thoughts * RATES.thoughts;
  }
  return Number(usd.toFixed(6));
}

function openSocket(url: string) {
  const ctor = (globalThis as unknown as { WebSocket?: new (url: string) => ProbeSocket })
    .WebSocket;
  if (!ctor) throw new Error("WebSocket is unavailable");
  return new ctor(url);
}

async function textOf(data: unknown) {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data))
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.text();
  return String(data);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
