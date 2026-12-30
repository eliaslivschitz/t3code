import { hintedCallerLanguage, liveLanguageCode } from "./liveSpeechLanguage.ts";
import { liveToolArgument } from "./liveToolArguments.ts";
import type {
  buildGeminiLiveSetupMessage,
  GeminiLiveInboundEvent,
  LiveCallOptions,
} from "./geminiLive.ts";
import type { GeminiLiveSocketLike } from "./liveConnection.ts";
import {
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  LIVE_CAPTURE_RATE,
  encodePcm16Base64,
  decodePcm16Base64,
  decodeBase64Bytes,
  pcm16FrameFromBytes,
} from "./livePcm.ts";

/**
 * Semantic detection misreads Hebrew: it waited up to 4.5 s after a short sentence, yet cut a third
 * of the sentences with a pause of about a second. This silence outlasts such a pause.
 */
const HEBREW_SILENCE_MS = 1_300;
const TRANSCRIPTION_MODEL = "gpt-transcribe";
const KEYWORD_MAX_CHARS = 120;

/**
 * Names the caller may say, for the written transcript. Only names the instructions already carry.
 * OpenAI refuses the whole session over an angle bracket or a line break in one of them.
 */
function transcriptionKeywords({ thread, visibleThread, assistantProject }: LiveCallOptions) {
  if (!visibleThread) return [];
  const names = [
    assistantProject?.projectTitle,
    assistantProject?.sourceThread?.threadTitle,
    thread,
  ];
  return [
    ...new Set(
      names.flatMap((name) => {
        const keyword = name?.replace(/[<>\p{Cc}\s]+/gu, " ").trim();
        // By code point, so a cut never leaves half an emoji.
        return keyword ? [[...keyword].slice(0, KEYWORD_MAX_CHARS).join("").trim()] : [];
      }),
    ),
  ];
}

export function buildOpenAIRealtimeSetup(
  options: LiveCallOptions,
  setup: ReturnType<typeof buildGeminiLiveSetupMessage>["setup"],
) {
  const prefs = options.preferences;
  const language = liveLanguageCode(prefs?.language);
  const hinted = hintedCallerLanguage(prefs?.language, options.visibleThread);
  const keywords = transcriptionKeywords(options);
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: setup.systemInstruction?.parts.map((part) => part.text).join("\n"),
      output_modalities: [options.assistantPipeline?.speak === false ? "text" : "audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE },
          turn_detection:
            !prefs || prefs.patience === "quick"
              ? { type: "server_vad", interrupt_response: prefs?.interruptible !== false }
              : prefs.patience === "balanced" && hinted?.code === "he"
                ? {
                    type: "server_vad",
                    silence_duration_ms: HEBREW_SILENCE_MS,
                    interrupt_response: prefs.interruptible !== false,
                  }
                : {
                    // Semantic detection waits through a thinking pause instead of answering mid-sentence.
                    type: "semantic_vad",
                    eagerness: prefs.patience === "patient" ? "low" : "auto",
                    interrupt_response: prefs.interruptible !== false,
                  },
          ...(setup.inputAudioTranscription && {
            transcription: {
              model: TRANSCRIPTION_MODEL,
              ...(hinted
                ? { languages: hinted.transcriptionLanguages, prompt: hinted.transcriptionPrompt }
                : language
                  ? { languages: [language.split("-")[0]!.toLowerCase()] }
                  : {}),
              ...(keywords.length > 0 && { keywords }),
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
            const parameters = "parameters" in declaration ? declaration.parameters : undefined;
            const required = parameters && "required" in parameters ? parameters.required : [];
            const fields = parameters ? Object.keys(parameters.properties) : [];
            return {
              type: "function",
              name: declaration.name,
              description: declaration.description,
              parameters: {
                type: "object",
                required,
                properties: Object.fromEntries(fields.map((key) => [key, { type: "string" }])),
              },
            };
          }),
        ) ?? [],
    },
  };
}

// App builds from before capture at 24 kHz deliver 16 kHz, and Realtime takes only 24 kHz PCM.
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
  let modelItem = "";
  let trailingByte: number | undefined;
  let itemStart = 0;
  let itemDuration = 0;
  let responseActive = false;
  let callerSpeaking = false;
  let interruptedItem = "";
  let continuationPending = false;
  let configured = false;
  let frames = 0;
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
        // A second local utterance may have arrived since we requested this response.
        if (input.assistantPipeline?.mode !== "text") continuationPending = false;
        responseActive = true;
        return [];
      case "error": {
        const code = isRecord(event.error) ? event.error.code : undefined;
        if (!configured)
          return [
            { type: "failed", failure: code === "insufficient_quota" ? "rate-limit" : "refused" },
          ];
        if (code === "conversation_already_has_active_response") {
          responseActive = true;
          continuationPending = true;
        }
        // Any other error is about one message, such as a cut that arrived after the reply ended.
        return [];
      }
      case "session.updated":
        configured = true;
        return [{ type: "setupComplete" }];
      case "response.output_audio.delta": {
        if (typeof event.delta !== "string" || typeof event.item_id !== "string") return [];
        if (event.item_id === interruptedItem) return [];
        modelItem = event.item_id;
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
        if (input.preferences?.interruptible === false) return [{ type: "speechStarted" }];
        const heard = Math.max(0, Math.floor(now() - itemStart));
        if (playbackItem && heard < itemDuration) {
          socket.send(
            JSON.stringify({
              type: "conversation.item.truncate",
              item_id: playbackItem,
              content_index: 0,
              audio_end_ms: heard,
            }),
          );
        }
        interruptedItem = playbackItem || modelItem || interruptedItem;
        playbackItem = "";
        modelItem = "";
        return [{ type: "speechStarted" }, { type: "interrupted" }];
      }
      case "input_audio_buffer.speech_stopped":
        callerSpeaking = false;
        // Server VAD creates the reply to this utterance with the newly added result in context.
        return [{ type: "speechStopped" }];
      case "input_audio_buffer.committed":
        return typeof event.item_id === "string" ? [{ type: "words", item: event.item_id }] : [];
      case "conversation.item.input_audio_transcription.completed":
        if (typeof event.transcript !== "string") return [];
        return [
          {
            type: "usage",
            usage: {
              ...(isRecord(event.usage) ? event.usage : {}),
              model: TRANSCRIPTION_MODEL,
            },
          },
          {
            type: "transcript",
            speaker: "user",
            text: event.transcript + "\n",
            ...(typeof event.item_id === "string" && { item: event.item_id }),
          },
        ];
      case "response.output_text.delta":
      case "response.output_audio_transcript.delta":
        if (typeof event.delta !== "string" || event.item_id === interruptedItem) return [];
        if (typeof event.item_id === "string") modelItem = event.item_id;
        return [{ type: "transcript", speaker: "model", text: event.delta }];
      case "response.output_text.done":
      case "response.output_audio_transcript.done":
        return [{ type: "transcript", speaker: "model", text: "\n" }];
      case "response.done": {
        responseActive = false;
        modelItem = "";
        const response = event.response;
        if (!isRecord(response)) return [];
        const events: GeminiLiveInboundEvent[] = [];
        if (isRecord(response.usage)) events.push({ type: "usage", usage: response.usage });
        if (response.status === "failed") {
          const details = isRecord(response.status_details) ? response.status_details : {};
          const code = isRecord(details.error) ? details.error.code : undefined;
          const failure = code === "insufficient_quota" ? "rate-limit" : "unavailable";
          return [...events, { type: "failed", failure }];
        }
        events.push({ type: "turnComplete" });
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
          pendingTools.add(item.call_id);
          events.push({
            type: "tool",
            id: item.call_id,
            name: item.name,
            text: isRecord(args) ? liveToolArgument(item.name, args) : "",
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
    text(text: string) {
      socket.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
        }),
      );
      continuationPending = true;
      continueAfterTools();
    },
    audio(data: string, rate: number) {
      const audio = rate === LIVE_CAPTURE_RATE.openai ? data : upsample(data);
      socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
    },
    /** Every image stays in the conversation and is paid for with each reply, so a live view keeps one. */
    image(data: string, live: boolean) {
      const frame = (index: number) => "t3-frame-" + index;
      if (live && frames > 0)
        socket.send(JSON.stringify({ type: "conversation.item.delete", item_id: frame(frames) }));
      socket.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: {
            ...(live && { id: frame(++frames) }),
            type: "message",
            role: "user",
            content: [{ type: "input_image", image_url: "data:image/jpeg;base64," + data }],
          },
        }),
      );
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
