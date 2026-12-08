import { recentCallerSpokeHebrew } from "./liveSpeechLanguage.ts";
import type {
  buildGeminiLiveSetupMessage,
  GeminiLiveInboundEvent,
  GeminiLiveSocketLike,
  LiveCallOptions,
} from "./geminiLive.ts";
import {
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  encodePcm16Base64,
  decodePcm16Base64,
  decodeBase64Bytes,
  pcm16FrameFromBytes,
} from "./livePcm.ts";

export function buildOpenAIRealtimeSetup(
  options: LiveCallOptions,
  setup: ReturnType<typeof buildGeminiLiveSetupMessage>["setup"],
) {
  const prefs = options.preferences;
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: setup.systemInstruction?.parts.map((part) => part.text).join("\n"),
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE },
          turn_detection:
            !prefs || prefs.patience === "quick"
              ? { type: "server_vad", interrupt_response: prefs?.interruptible !== false }
              : {
                  // Semantic detection waits through a thinking pause instead of answering mid-sentence.
                  type: "semantic_vad",
                  eagerness: prefs.patience === "patient" ? "low" : "auto",
                  interrupt_response: prefs.interruptible !== false,
                },
          ...(setup.inputAudioTranscription && {
            transcription: {
              model: "gpt-4o-mini-transcribe",
              ...(prefs?.language?.trim()
                ? { language: prefs.language.trim().split(/[-_]/)[0]?.toLowerCase() }
                : recentCallerSpokeHebrew(options.visibleThread)
                  ? { prompt: "השיחה בעברית. שמות מוצרים ומונחי קוד יכולים להופיע באנגלית." }
                  : {}),
            },
          }),
        },
        output: {
          format: { type: "audio/pcm", rate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE },
          voice: prefs?.voice || "marin",
        },
      },
      tools:
        setup.tools?.flatMap(({ functionDeclarations }) =>
          functionDeclarations.map((declaration) => {
            const required = "parameters" in declaration ? declaration.parameters.required : [];
            return {
              type: "function",
              name: declaration.name,
              description: declaration.description,
              parameters: {
                type: "object",
                required,
                properties: Object.fromEntries(required.map((key) => [key, { type: "string" }])),
              },
            };
          }),
        ) ?? [],
    },
  };
}

// Both capture backends supply 16 kHz PCM. Realtime WebSocket PCM input is 24 kHz.
function upsample(base64: string) {
  const input = decodePcm16Base64(base64);
  const output = new Int16Array(Math.round(input.length * 1.5));
  for (let i = 0; i < output.length; i++) {
    const position = (i * 2) / 3;
    const index = Math.floor(position);
    const left = input[index]!;
    output[i] = left + ((input[index + 1] ?? left) - left) * (position - index);
  }
  return encodePcm16Base64(output);
}

export function createOpenAIRealtimeWire(
  input: LiveCallOptions,
  socket: GeminiLiveSocketLike,
  handled: ReadonlySet<string>,
  now: () => number,
  playbackEnd: () => number,
) {
  const pendingTools = new Set<string>();
  let playbackItem = "";
  let trailingByte: number | undefined;
  let itemStart = 0;
  let itemDuration = 0;
  let responseActive = false;
  let callerSpeaking = false;
  let interruptedItem = "";
  let continuationPending = false;
  function continueAfterTools() {
    if (!continuationPending || responseActive || callerSpeaking || pendingTools.size) return;
    continuationPending = false;
    responseActive = true;
    socket.send(JSON.stringify({ type: "response.create" }));
  }
  function parseOpenAI(event: unknown): GeminiLiveInboundEvent[] {
    if (!isRecord(event)) return [];
    switch (event.type) {
      case "response.created":
        continuationPending = false;
        responseActive = true;
        return [];
      case "error":
        if (
          isRecord(event.error) &&
          typeof event.error.event_id === "string" &&
          event.error.event_id.startsWith("t3-truncate-")
        )
          return [];
        if (
          isRecord(event.error) &&
          event.error.code === "conversation_already_has_active_response"
        ) {
          responseActive = true;
          continuationPending = true;
          return [];
        }
        throw new Error("Realtime session error");
      case "session.updated":
        return [{ type: "setupComplete" }];
      case "response.output_audio.delta": {
        if (typeof event.delta !== "string" || typeof event.item_id !== "string") return [];
        if (event.item_id === interruptedItem) return [];
        if (playbackItem !== event.item_id) {
          playbackItem = event.item_id;
          trailingByte = undefined;
          itemStart = Math.max(now(), playbackEnd());
          itemDuration = 0;
        }
        let bytes = decodeBase64Bytes(event.delta);
        let encoded: string | undefined = event.delta;
        if (trailingByte !== undefined) {
          const joined = new Uint8Array(bytes.length + 1);
          joined[0] = trailingByte;
          joined.set(bytes, 1);
          bytes = joined;
          encoded = undefined;
        }
        trailingByte = bytes.length % 2 ? bytes[bytes.length - 1] : undefined;
        if (bytes.length < 2) return [];
        const frame = pcm16FrameFromBytes(bytes, encoded);
        itemDuration += (1000 * frame.pcm16.length) / frame.sampleRate;
        return [{ type: "audio", frame }];
      }
      case "input_audio_buffer.speech_started": {
        callerSpeaking = true;
        if (input.preferences?.interruptible === false) return [];
        const heard = Math.max(0, Math.floor(now() - itemStart));
        if (playbackItem && heard < itemDuration) {
          socket.send(
            JSON.stringify({
              type: "conversation.item.truncate",
              event_id: "t3-truncate-" + playbackItem,
              item_id: playbackItem,
              content_index: 0,
              audio_end_ms: heard,
            }),
          );
        }
        interruptedItem = playbackItem;
        playbackItem = "";
        return [{ type: "interrupted" }];
      }
      case "input_audio_buffer.speech_stopped":
        callerSpeaking = false;
        // Server VAD creates the reply to this utterance with the newly added result in context.
        return [];
      case "conversation.item.input_audio_transcription.completed":
        if (typeof event.transcript !== "string") return [];
        return [
          {
            type: "usage",
            usage: {
              ...(isRecord(event.usage) ? event.usage : {}),
              model: "gpt-4o-mini-transcribe",
            },
          },
          { type: "transcript", speaker: "user", text: event.transcript + "\n" },
        ];
      case "response.output_audio_transcript.done":
        return typeof event.transcript === "string"
          ? [
              {
                type: "transcript",
                speaker: "model",
                text: event.transcript + "\n",
              },
            ]
          : [];
      case "response.done": {
        responseActive = false;
        const response = event.response;
        if (!isRecord(response)) return [];
        const events: GeminiLiveInboundEvent[] = [];
        if (isRecord(response.usage)) events.push({ type: "usage", usage: response.usage });
        if (response.status === "failed") throw new Error("Realtime response failed");
        if (response.status !== "completed" || !Array.isArray(response.output)) {
          continueAfterTools();
          return events;
        }
        for (const item of response.output) {
          if (
            !isRecord(item) ||
            item.type !== "function_call" ||
            typeof item.call_id !== "string" ||
            typeof item.name !== "string" ||
            handled.has(item.call_id)
          )
            continue;
          let args: unknown;
          try {
            args = JSON.parse(String(item.arguments));
          } catch {
            args = null;
          }
          const value = isRecord(args)
            ? args[item.name === "search_visible_thread" ? "query" : "text"]
            : null;
          pendingTools.add(item.call_id);
          events.push({
            type: "tool",
            id: item.call_id,
            name: item.name,
            text: typeof value === "string" ? value.trim() : "",
          });
        }
        continueAfterTools();
        return events;
      }
      default:
        return [];
    }
  }
  return {
    parse: parseOpenAI,
    runResult(text: string) {
      socket.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
        }),
      );
      continuationPending = true;
      continueAfterTools();
    },
    media(field: "audio" | "video", data: string) {
      const event =
        field === "audio"
          ? { type: "input_audio_buffer.append", audio: upsample(data) }
          : {
              type: "conversation.item.create",
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_image", image_url: "data:image/jpeg;base64," + data }],
              },
            };
      socket.send(JSON.stringify(event));
    },
    respond(id: string, response: object) {
      socket.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: {
            type: "function_call_output",
            call_id: id,
            output: JSON.stringify(response),
          },
        }),
      );
      pendingTools.delete(id);
      continuationPending = true;
      continueAfterTools();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
