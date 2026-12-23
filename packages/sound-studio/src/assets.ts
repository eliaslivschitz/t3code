export interface Pinned {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}
const CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
export const ORT_CPU: Record<"script" | "glue" | "wasm", Pinned> = {
  script: {
    url: CDN + "ort.wasm.min.js",
    bytes: 53796,
    sha256: "b8a78c408c40da65fdc8ba0846f7b2948e92a4c6d6b23cc8e4165e428ad95443",
  },
  glue: {
    url: CDN + "ort-wasm-simd-threaded.mjs",
    bytes: 24738,
    sha256: "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
  },
  wasm: {
    url: CDN + "ort-wasm-simd-threaded.wasm",
    bytes: 14848852,
    sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
  },
};
export const ORT_GPU: typeof ORT_CPU = {
  script: {
    url: CDN + "ort.webgpu.min.js",
    bytes: 70811,
    sha256: "03f4423bd12fdbf5eb4ffcf6c1a3c471c760e10c2a1533f1ca64f5a7619c7731",
  },
  glue: {
    url: CDN + "ort-wasm-simd-threaded.asyncify.mjs",
    bytes: 53457,
    sha256: "59cf781530e1a16df2a291d78798e3ec1152467edaec402d6f9599d85047c302",
  },
  wasm: {
    url: CDN + "ort-wasm-simd-threaded.asyncify.wasm",
    bytes: 28747738,
    sha256: "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec",
  },
};
