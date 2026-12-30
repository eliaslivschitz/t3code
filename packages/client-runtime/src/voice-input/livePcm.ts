export const GEMINI_LIVE_OUTPUT_SAMPLE_RATE = 24_000;
/** The microphone rate each provider takes without another conversion. */
export const LIVE_CAPTURE_RATE = { gemini: 16_000, openai: 24_000 } as const;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_CHUNK_BYTES = 0x8000;

export type GeminiLiveAudioFrame = {
  readonly base64: string;
  readonly bytes: Uint8Array;
  readonly pcm16: Int16Array;
  readonly sampleRate: number;
  /** Local wait cue. Playback drops it when model audio or a flush arrives. */
  readonly cue?: boolean;
};

export function encodePcm16Base64(pcm: Int16Array | Uint8Array): string {
  const bytes =
    pcm instanceof Int16Array ? new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength) : pcm;
  return encodeBase64(bytes);
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  const decode = globalThis.atob;
  if (typeof decode !== "function") return decodeBase64Pure(base64);
  const binary = decode(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i) & 0xff;
  return bytes;
}

export function decodePcm16Base64(base64: string): Int16Array {
  return pcm16Frame(base64).pcm16;
}

function encodeBase64(bytes: Uint8Array): string {
  const encode = globalThis.btoa;
  if (typeof encode !== "function") return encodeBase64Pure(bytes);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length);
    const chunk = new Array<string>(end - offset);
    for (let i = offset; i < end; i += 1) chunk[i - offset] = String.fromCharCode(bytes[i]!);
    binary += chunk.join("");
  }
  return encode(binary);
}

function encodeBase64Pure(bytes: Uint8Array): string {
  let out = "";
  const extra = bytes.length % 3;
  const end = bytes.length - extra;
  for (let i = 0; i < end; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64_ALPHABET[n >>> 18]! +
      BASE64_ALPHABET[(n >>> 12) & 63]! +
      BASE64_ALPHABET[(n >>> 6) & 63]! +
      BASE64_ALPHABET[n & 63]!;
  }
  if (extra === 1) {
    const n = bytes[end]!;
    out += BASE64_ALPHABET[n >>> 2]! + BASE64_ALPHABET[(n & 3) << 4]! + "==";
  } else if (extra === 2) {
    const n = (bytes[end]! << 8) | bytes[end + 1]!;
    out +=
      BASE64_ALPHABET[n >>> 10]! +
      BASE64_ALPHABET[(n >>> 4) & 63]! +
      BASE64_ALPHABET[(n & 15) << 2]! +
      "=";
  }
  return out;
}

function decodeBase64Pure(input: string): Uint8Array {
  const cleaned = input.replace(/[\r\n\s]/g, "");
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) throw new Error("Invalid base64");
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((cleaned.length / 4) * 3 - padding);
  let offset = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const last = i + 4 >= cleaned.length;
    const n =
      (base64Value(cleaned.charCodeAt(i)) << 18) |
      (base64Value(cleaned.charCodeAt(i + 1)) << 12) |
      ((last && padding === 2 ? 0 : base64Value(cleaned.charCodeAt(i + 2))) << 6) |
      (last && padding > 0 ? 0 : base64Value(cleaned.charCodeAt(i + 3)));
    out[offset] = n >>> 16;
    offset += 1;
    if (offset < out.length) {
      out[offset] = (n >>> 8) & 0xff;
      offset += 1;
    }
    if (offset < out.length) {
      out[offset] = n & 0xff;
      offset += 1;
    }
  }
  return out;
}

function base64Value(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  throw new Error("Invalid base64");
}

export function pcm16Frame(base64: string, mimeType = ""): GeminiLiveAudioFrame {
  return pcm16FrameFromBytes(decodeBase64Bytes(base64), base64, mimeType);
}

export function pcm16FrameFromBytes(
  decoded: Uint8Array,
  base64?: string,
  mimeType = "",
): GeminiLiveAudioFrame {
  const length = decoded.byteLength & ~1;
  const bytes = length === decoded.byteLength ? decoded : decoded.subarray(0, length);
  return {
    base64: base64 && length === decoded.byteLength ? base64 : encodeBase64(bytes),
    bytes,
    pcm16: new Int16Array(bytes.buffer, bytes.byteOffset, length / 2),
    sampleRate: sampleRateFromMime(mimeType),
  };
}

function sampleRateFromMime(mimeType: string): number {
  const match = /(?:^|[;\s])rate=(\d+)/i.exec(mimeType);
  const rate = match ? Number(match[1]) : GEMINI_LIVE_OUTPUT_SAMPLE_RATE;
  return Number.isInteger(rate) && rate > 0 ? rate : GEMINI_LIVE_OUTPUT_SAMPLE_RATE;
}
