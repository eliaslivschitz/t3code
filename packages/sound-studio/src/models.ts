import type { Pinned } from "./assets.ts";
import { ENCODER_EDITS } from "./npu-edits.ts";
import type { Device } from "./types.ts";

/** Turns a pinned file into another one on the phone. */
export interface Edits {
  /** Of the result, which is what the NPU runs. */
  readonly sha256: string;
  /** How many bytes to drop, what to put there in base64, and the places in the pinned file. */
  readonly bytes: readonly (readonly [drop: number, put: string, at: readonly number[]])[];
}
export interface Model {
  readonly label: string;
  /** Plain ONNX for the CPU and, unless a half-precision `gpu` file can be used, for the GPU. */
  readonly cpu: Pinned;
  readonly gpu?: Pinned;
  /** Runs on the phone's NPU once these free sizes are fixed; the phone compiles it the first time. */
  readonly npu?: Readonly<Record<string, number>>;
  readonly trial?: Trial;
  /** A file for the NPU that nothing uses until this phone compared it with its CPU; see npu.ts. */
  readonly checked?: {
    readonly file: Pinned;
    readonly dims: Readonly<Record<string, number>>;
    readonly edits: Edits;
  };
  readonly devices: readonly Device[];
  /** So quick that the page runs it itself even when the phone could. */
  readonly small?: true;
  /** Outputs that only feed the next call and so never need to leave the graphics chip. */
  readonly stays?: readonly string[];
}
/** A model compiled ahead for the NPU of one chip, because it is too big for the phone to compile. */
export interface Trial {
  /** As the phone names its own chip. */
  readonly chip: string;
  /** The small file that is opened. It names `data` by its hash. */
  readonly open: Omit<Pinned, "url">;
  readonly data: Omit<Pinned, "url">;
}
export const trialFiles = ({ open, data }: Omit<Trial, "chip">, folder: string) => ({
  open: { ...open, url: `${folder}/${open.sha256}.onnx` },
  data: { ...data, url: `${folder}/${data.sha256}.bin` },
});
/** Why the phone cannot try it, or nothing when it can. `chip` is unset in an app that is too old. */
export function trialBlocked(
  { chip }: Pick<Trial, "chip">,
  native: ReadonlySet<Device>,
  own: string | undefined,
  available = native.has("npu-trial"),
) {
  if (!native.has("npu")) return "NPU עובד רק מתוך T3Code+\u200e בטלפון.";
  if (own === undefined)
    return "צריך גרסה חדשה יותר של T3Code+\u200e כדי לנסות את המודל הזה על NPU.";
  if (!own.toUpperCase().includes(chip))
    return `הקובץ ל־NPU נבנה לשבב ${chip}, ובטלפון הזה יש ${own || "שבב אחר"}.`;
  if (!available) return "הקובץ ל־NPU מוכן, אבל עוד אין מאיפה להוריד אותו.";
  return undefined;
}
/** Where a model runs when its node is set to `device`. Parts that cannot run there stay on the CPU. */
export function placeOf(model: Model, device: Device, native: Iterable<Device>): Device {
  const can =
    device === "npu" || device === "npu-trial" || device === "npu-checked"
      ? { npu: model.npu, "npu-trial": model.trial, "npu-checked": model.checked }[device] !==
          undefined && [...native].includes(device)
      : model.devices.includes(device);
  return can ? device : "cpu";
}
const memory = (layers: number) =>
  Array.from({ length: layers }, (_, l) =>
    ["decoder.key", "decoder.value", "encoder.key", "encoder.value"].map(
      (part) => `present.${l}.${part}`,
    ),
  ).flat();

const hf = (repo: string, revision: string, file: string) =>
  `https://huggingface.co/${repo}/resolve/${revision}/${file}`;
const ASR = [
  "ivrit-ai/zipformer2-66m-streaming-he",
  "ee769a2a13b887f91572eec349458bfb0fe79e7a",
] as const;
const SPK = [
  "csukuangfj/speaker-embedding-models",
  "7829dca2f727a909e19d85983779c16db91a8f98",
] as const;
const HE_EN = [
  "sivelsguy/opus-mt-tc-big-he-en-onnx",
  "12ea8a2c09c6b445b616ecc601ec74a86086bb15",
] as const;
const TURBO = [
  "ivrit-ai/whisper-large-v3-turbo-onnx",
  "edb17b6b65f60a299d4b620d043e15b60321e5ff",
] as const;
const BLUE = ["notmax123/BlueV3-onnx", "e9fbcd90b01e0f265c176ce00533bb14fc329944"] as const;
const VOX = ["arbazsiddiqui/voxlock", "1df3074af3359070ec1c08d9627f3a28d711b9b9"] as const;

export const MODELS: Record<string, Model> = {
  "asr-enc": {
    label: "תמלול עברית חי",
    cpu: {
      url: hf(...ASR, "sherpa-onnx/encoder.int8.onnx"),
      bytes: 70478964,
      sha256: "6c6febcb74a09435315a1d872a6539f6e7fc2c333533f14c74edc0e85c49ffcd",
    },
    // The NPU cannot run the dynamic int8 of the other file. This one is the same model in half
    // precision, and N, the number of streams, is the only free size of all its 99 inputs.
    checked: {
      file: {
        url: hf(...ASR, "onnx/encoder.fp16.onnx"),
        bytes: 131384201,
        sha256: "d3804a11c950c2925fc94c0a04e8563d9e47955cc9289522450906d93e0a3c2f",
      },
      dims: { N: 1 },
      edits: ENCODER_EDITS,
    },
    devices: ["cpu"],
  },
  "asr-dec": {
    label: "תמלול עברית חי",
    cpu: {
      url: hf(...ASR, "sherpa-onnx/decoder.int8.onnx"),
      bytes: 1049105,
      sha256: "feb03e7c8aa761593a9284a6fa1e91259be3702de75f630062256c1a59c5a906",
    },
    small: true,
    devices: ["cpu"],
  },
  "asr-join": {
    label: "תמלול עברית חי",
    cpu: {
      url: hf(...ASR, "sherpa-onnx/joiner.int8.onnx"),
      bytes: 771805,
      sha256: "1d2c6d8e6dabc5eb52de52e95718e9bdfbffbfe7ead3808fb5ffd74e83bd9cae",
    },
    small: true,
    devices: ["cpu"],
  },
  "spk-base": {
    label: "טביעת קול בסיסית",
    cpu: {
      url: hf(...SPK, "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
      bytes: 39593762,
      sha256: "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498",
    },
    npu: { N: 1, T: 50 },
    devices: ["cpu", "gpu"],
  },
  "spk-v2": {
    label: "טביעת קול מדויקת",
    cpu: {
      url: hf(...SPK, "3dspeaker_speech_eres2netv2_sv_zh-cn_16k-common.onnx"),
      bytes: 71441527,
      sha256: "eda0bf86422a9725a3523d5a1d3d75dedf340664e0ba65cfc1c7b2a78b6cf0b5",
    },
    npu: { N: 1, T: 50 },
    devices: ["cpu", "gpu"],
  },
  "spk-en": {
    label: "טביעת קול מהירה",
    cpu: {
      url: hf(...SPK, "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx"),
      bytes: 29596979,
      sha256: "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5",
    },
    devices: ["cpu", "gpu"],
  },
  seg: {
    label: "מי מדבר עם מי",
    cpu: {
      url: hf(
        "onnx-community/pyannote-segmentation-3.0",
        "733a93b6473d019a773298e08cefa686894b1854",
        "onnx/model.onnx",
      ),
      bytes: 5986908,
      sha256: "057ee564753071c0b09b5b611648b50ac188d50846bff5f01e9f7bbf1591ea25",
    },
    devices: ["cpu", "gpu"],
  },
  "iso-enroll": {
    label: "בידוד קול",
    cpu: {
      url: hf(...VOX, "onnx/v2/enroll_fp16.onnx"),
      bytes: 10893975,
      sha256: "96515a725cf0466450a41c565887a07e8c0fb0c89f6bbfbc01214433029a2f6c",
    },
    devices: ["cpu"],
  },
  "iso-chunk": {
    label: "בידוד קול",
    cpu: {
      url: hf(...VOX, "onnx/v2/chunk_int8.onnx"),
      bytes: 56560589,
      sha256: "c50ffdc8d723fd4f91cb08889f3d0143491f95967b705f35c444a0b4afe88172",
    },
    devices: ["cpu"],
  },
  gtcrn: {
    label: "ניקוי רעש קל",
    cpu: {
      url: hf(
        "bitsydarel/gtcrn-onnx",
        "080f79f8c66b07e655347137d734d5556117eda3",
        "gtcrn_simple.onnx",
      ),
      bytes: 535638,
      sha256: "e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534",
    },
    npu: {},
    small: true,
    devices: ["cpu"],
  },
  vad: {
    label: "זיהוי דיבור",
    cpu: {
      url: hf(
        "onnx-community/silero-vad",
        "e71cae966052b992a7eca6b17738916ce0eca4ec",
        "onnx/model.onnx",
      ),
      bytes: 2243022,
      sha256: "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808",
    },
    small: true,
    devices: ["cpu"],
  },
  "spk-redim": {
    label: "טביעת קול ReDimNet",
    cpu: {
      url: hf(
        "diarizeapp/redimnet2-b3-onnx",
        "f14a5ada7fd670519dcb85e199cf721045ae8505",
        "redimnet2_b3_lm.int8.onnx",
      ),
      bytes: 16700773,
      sha256: "92db47cd1b618c0e719e63182eaf723fa07ffb7bbc715f7d6c51669ddac7ae0c",
    },
    devices: ["cpu"],
  },
  dpdfnet: {
    label: "ניקוי רעש חזק",
    cpu: {
      url: hf("Ceva-IP/DPDFNet", "dd6818d00f50c836fed43a6243ebe49116de5964", "onnx/dpdfnet2.onnx"),
      bytes: 10178747,
      sha256: "4f0ee28935b4a32abecc717d745416976565834d839601acf43031094b4dc94c",
    },
    small: true,
    devices: ["cpu"],
  },
  zipenhancer: {
    label: "ניקוי אולפן",
    cpu: {
      url: hf(
        "PatiPix/ZipEnhancer-ONNX",
        "675ed98df737880f60699cb5f390b481d78bb206",
        "zipenhancer.onnx",
      ),
      bytes: 9591998,
      sha256: "4ae0b92cd0d5933dc3f4896cd0ad62132e0249d4b6f4b33d95c7518a364d3c70",
    },
    devices: ["cpu", "gpu"],
  },
  sounds: {
    label: "זיהוי צלילים",
    cpu: {
      url: hf(
        "Chris-Kode/efficientat-mn10-as-onnx",
        "81f0e383972c52b354de924778fec25b2a4a29d3",
        "efficientat-mn10-as.onnx",
      ),
      bytes: 20200590,
      sha256: "bec20620ab8be5e41297b45845f6fb116fbe42cd4da339ad7d44f27630b7a504",
    },
    devices: ["cpu", "gpu"],
  },
  language: {
    label: "זיהוי שפה",
    cpu: {
      url: hf(
        "bragigmbh/voxlingua107-ecapa-onnx",
        "7e3d94223ea316e87c3624a6f2df45e114ce7b4f",
        "voxlingua107_ecapa.onnx",
      ),
      bytes: 85347034,
      sha256: "4d222decbb885489b130affe3be824e55c43e73f663bd18d8a1cc116ab7e7df0",
    },
    devices: ["cpu", "gpu"],
  },
  turn: {
    label: "סוף דיבור",
    cpu: {
      url: hf(
        "pipecat-ai/smart-turn-v3",
        "f766f81d3cfdf7737ac64aad813d91bbfd56bf93",
        "smart-turn-v3.2-cpu.onnx",
      ),
      bytes: 8679182,
      sha256: "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f",
    },
    devices: ["cpu"],
  },
  keyword: {
    label: "מילת הפעלה",
    cpu: {
      url: hf(
        "androiddrew/google-speech-embedding-onnx",
        "e38c9f3880a56ba46e5094af7b69e78d3d2c4b7b",
        "model.onnx",
      ),
      bytes: 2183225,
      sha256: "bfef7f0ace055206df8aeab960bb0fbe6e44898a8549ef79ae6a1ed6591169d3",
    },
    small: true,
    devices: ["cpu"],
  },
  "whisper-enc": {
    label: "תמלול מדויק, חלק א",
    cpu: {
      url: hf(...TURBO, "onnx/encoder_model_q4.onnx"),
      bytes: 424915933,
      sha256: "a5ff5dc17cbbf54e2713047d3d875f9be287e60d356d1b51b3ae000f82db96a7",
    },
    gpu: {
      url: hf(...TURBO, "onnx/encoder_model_q4f16.onnx"),
      bytes: 369947784,
      sha256: "68e295aa55129fbbf31432d16bd2a11498620dedc4aa6e5f070771b82ceb6b6d",
    },
    trial: {
      chip: "SM8850",
      open: {
        bytes: 1024,
        sha256: "26c467db9baa5d8a496a51c2aee8935440477a3f41c7ae4cec98259a2ff21eca",
      },
      data: {
        bytes: 1375850496,
        sha256: "d1be2c1474bac2ee3724ca8eadfd6cc41d49ec096a2d6bddc755d9451e755d6c",
      },
    },
    devices: ["cpu", "gpu"],
  },
  "whisper-dec": {
    label: "תמלול מדויק, חלק ב",
    cpu: {
      url: hf(...TURBO, "onnx/decoder_model_merged_q4.onnx"),
      bytes: 334046098,
      sha256: "b5dda031dcb91fb47929e5fd60212fe2203b2b39b72733d47c648b986a74455c",
    },
    gpu: {
      url: hf(...TURBO, "onnx/decoder_model_merged_q4f16.onnx"),
      bytes: 193401635,
      sha256: "dd2c65af4523e903d993e5bb2c2c8fa1ca830540d8d2e531caa93ec17b2b673a",
    },
    devices: ["cpu", "gpu"],
    stays: memory(4),
  },
  "he-en-enc": {
    label: "תרגום לאנגלית, חלק א",
    cpu: {
      url: hf(...HE_EN, "onnx/encoder_model_quantized.onnx"),
      bytes: 138724310,
      sha256: "ce843cbb8abbf79ed08a4918b69be5bf8de8046148ed8f5e1dbcee56bf76893d",
    },
    devices: ["cpu"],
  },
  "he-en-dec": {
    label: "תרגום לאנגלית, חלק ב",
    cpu: {
      url: hf(...HE_EN, "onnx/decoder_model_merged_quantized.onnx"),
      bytes: 226519278,
      sha256: "2d00a33f3dcb02bde2dcefb544da8a9783e23ed5fd41db6ab033513e31a6204c",
    },
    devices: ["cpu"],
  },
  "say-he": {
    label: "איך הוגים עברית",
    cpu: {
      url: hf(
        "notmax123/RenikudPlus",
        "679c56ca449d41873fb8ff7711ddf7563d28198f",
        "model_int8.onnx",
      ),
      bytes: 311605741,
      sha256: "0337468fad56eadf5ecc7becfdf21648a4d668de41de5bc27e860141b5afcadd",
    },
    devices: ["cpu"],
  },
  "speak-text": {
    label: "קול מדבר, חלק א",
    cpu: {
      url: hf(...BLUE, "onnx/text_encoder.onnx"),
      bytes: 27951369,
      sha256: "9dd84651a48048dce980d9d54c11fd3c04170602fb4f9e66957c08eeee2e55ba",
    },
    devices: ["cpu"],
  },
  "speak-time": {
    label: "קול מדבר, חלק ב",
    cpu: {
      url: hf(...BLUE, "onnx/duration_predictor_style.onnx"),
      bytes: 1524267,
      sha256: "46197a2c10f06e151adc6dd109082889e6aaf903c46ce25d798eebaa7b07e313",
    },
    devices: ["cpu"],
  },
  "speak-draw": {
    label: "קול מדבר, חלק ג",
    cpu: {
      url: hf(...BLUE, "onnx/vector_estimator.int8.onnx"),
      bytes: 66080072,
      sha256: "0f9ac63e1e501a1b4996d508b2c3b1aeb5d4ff4b4e91aa5e46fdbe9dc967f61e",
    },
    devices: ["cpu"],
  },
  "speak-wave": {
    label: "קול מדבר, חלק ד",
    cpu: {
      url: hf(...BLUE, "onnx/vocoder.onnx"),
      bytes: 101428551,
      sha256: "054a700e9ef17d43de203212dca335fa2cd000cd9ca7701df49fcc544b49ccbe",
    },
    devices: ["cpu"],
  },
};
const tiny = (kind: "web" | "models", file: string) =>
  kind === "web"
    ? `https://raw.githubusercontent.com/dkaraush/tinyasr/caecfc07cc1ebc5cc13337642ae7641c56455a6d/web/${file}`
    : hf("TelegramMessenger/TinyASR", "e536ec4abc61625b162a37275b9bdb6b23c1cc5d", `models/${file}`);

const TINYASR_SHARED = {
  bytes: 170663936,
  sha256: "af700ec04668d67b9138fb0c90874eac353a627a032a94f46990c10699c68ffe",
};
/**
 * The encoder of `tinyasr-he` with its weights, so another one needs these compiled again. The best
 * set is first: it keeps one copy of the weights for all sizes, which only a phone can prove. Each
 * size is in frames of 20 ms: the window of the live pass, then those that correct a sentence.
 */
export const TINYASR_NPU = {
  of: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
  chip: "SM8850",
  sets: [
    [
      {
        frames: 148,
        open: {
          bytes: 986,
          sha256: "aefdd7a9ddeee89692b53a9b89e69fdc55e298dc376f69b79b8ca8085eb62695",
        },
        data: TINYASR_SHARED,
      },
      {
        frames: 500,
        open: {
          bytes: 1173,
          sha256: "276290dcdbdd7eb49db8f3c41cd2cdb270e264e3be11bdfafe4b1ec0472e4b39",
        },
        data: TINYASR_SHARED,
      },
      {
        frames: 1228,
        open: {
          bytes: 1174,
          sha256: "04b226b3d0b84155b25aaf2fc6cda6a244323f50ecb3d82bfa62e21df64ddcd2",
        },
        data: TINYASR_SHARED,
      },
    ],
    [
      {
        frames: 148,
        open: {
          bytes: 988,
          sha256: "aa5c6d2b9fe7f773d3e1e88731014ed5099219790cbee4a251adcba4850fe8f6",
        },
        data: {
          bytes: 140054528,
          sha256: "a0e8e2d114d0fb3fea4f5eb4a8a1f8db5fb751ca8b30793e0250634f10f78e5b",
        },
      },
      {
        frames: 500,
        open: {
          bytes: 1173,
          sha256: "1e88250a8c74628a5ade43d41a9352fd4bdf1d60fc0488bef2685c7b6348fbca",
        },
        data: {
          bytes: 145145856,
          sha256: "cffcfe830ac8eafe9a8a77733e56c725a315baec6ec2410ca3645f59086d8252",
        },
      },
      {
        frames: 1228,
        open: {
          bytes: 1174,
          sha256: "f2e58721fb0aaf020d41b2ab233d13f96bf1c4de5f978e1eebe646fd23981c7f",
        },
        data: {
          bytes: 164560896,
          sha256: "a12673e1b7e9488ddf6f20174e344ccb158de29cdbaf8f645a34941672c49330",
        },
      },
    ],
  ],
};

export const FILES: Record<string, Pinned> = {
  "tinyasr-wasm": {
    url: tiny("web", "tinyasr.wasm"),
    bytes: 885977,
    sha256: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
  },
  "tinyasr-wasm-relaxed": {
    url: tiny("web", "tinyasr-relaxed.wasm"),
    bytes: 881201,
    sha256: "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d",
  },
  "tinyasr-vad": {
    url: tiny("models", "silero_vad.onnx.gz"),
    bytes: 1936861,
    sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
  },
  "tinyasr-he": {
    url: tiny("models", "he.tzf.gz"),
    bytes: 37799563,
    sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
  },
  "tinyasr-en": {
    url: tiny("models", "en-ru-uk.tzf.gz"),
    bytes: 33400935,
    sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
  },
  "asr-tokens": {
    url: hf(...ASR, "onnx/tokens.txt"),
    bytes: 17086,
    sha256: "e4ebb5e72a6aeef47437a55fa2308ebbedb7c51c557de7a89bf965c23ea9af4a",
  },
  "whisper-tokens": {
    url: hf(...TURBO, "tokenizer.json"),
    bytes: 3930645,
    sha256: "5c1bf30c9e716e1477bedef846b01be0013daecb89e9e3ef7ab89b23c178df1b",
  },
  "he-en-pieces": {
    url: hf(...HE_EN, "source.spm"),
    bytes: 881489,
    sha256: "13dabf370542066abcfd660e72887d0ce1296a04e15913d2ec47793656434257",
  },
  "he-en-vocab": {
    url: hf(...HE_EN, "vocab.json"),
    bytes: 2072892,
    sha256: "abe93c914993f4dd8c10a7ff9cd97e813fcd1dd28dafb539504b509d8ad6183f",
  },
  "say-rules": {
    url: "https://cdn.jsdelivr.net/npm/heb-tts-normalizer@0.2.0/pkg/web/heb_tts_normalizer_wasm_bg.wasm",
    bytes: 1262324,
    sha256: "42d6777ef45c309eb805cc65207dda223a3444bebe587ddc177d843302eacd65",
  },
  "say-english": {
    url: "https://cdn.jsdelivr.net/gh/cmusphinx/cmudict@74790861f652b15e4ac49015a90074ad62a27690/cmudict.dict",
    bytes: 3618488,
    sha256: "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22",
  },
  "speak-symbols": {
    url: hf(...BLUE, "onnx/vocab.json"),
    bytes: 3382,
    sha256: "9cf96e595f62ea8a36d3be6724b06fb821614c2938d0724852d1a25feff5bad5",
  },
  ...Object.fromEntries(
    // prettier-ignore
    ([
      ["maya", 288319, "e0e1ab7de876c6097b2c3e378ed4add4aef2744d98a7755c38e684f2d3760c41"],
      ["noa", 287992, "34fea6e7746dc16399640604c8de87564bd759659ee91c536c1d30a3e9bab49d"],
      ["lily", 288400, "8e3d320955ff8faf9ee5363111f9883ad476dd60d9919137d2851dd8c1ecefc1"],
      ["tamar", 288221, "2ee2bcce78444da3f29417812695ae54d075b95fafaaa05eab40bb1e7ed19766"],
      ["shira", 288188, "b42d26f1cb8d6ae58b0df074eba753442b56291aaf8d6e5ad2ac45ab66efcd53"],
      ["yael", 288284, "d8019210bc57798ae03448ecf71e58538d23a69c0c120f7989fa851fc99d1d5a"],
      ["emma", 288500, "e547c10547a306d3b81448c56e49a6ab03fababce23f15dc121eee19f4a1e9c4"],
      ["sara", 288412, "373ff9b480cc74961c0df98f9c7cfad9feff000b5ab08237d0e22844546c97a4"],
      ["adam", 288306, "6b296fe8cb515aca19c5e6accdfc755fe9450867cdd2c4a223414b8e7a734d03"],
      ["daniel", 288934, "4114b4183caa2f6336f575d380b877ea23015adc92f8d5184c9fef1b031c143a"],
      ["david", 288731, "07a2f81ac84142602c1c90dcea254af5c8497c4f116f71b2aaa403764c795945"],
      ["jonathan", 288527, "90f38ae4f18f585419c2705ed5ce0099a4e591258f75d5e872536318ff16bcd9"],
      ["ethan", 288722, "441e9ed43f163784d435353fe8baca5fb90a978450542eb993d6e656ceef3ab0"],
      ["michael", 288321, "6ddf319b702b438cc500bee7b85be47cc42d1259282b91428679636e37b2cd91"],
      ["ariel", 288782, "ac793ec51a7c4cf9fe4980fe254cbdb04f42ac2fbf37007b6e714a9348b9d6f2"],
    ] as const).map(([name, bytes, sha256]) => [
      `voice-${name}`,
      { url: hf(...BLUE, `voices/${name}.json`), bytes, sha256 },
    ]),
  ),
};
