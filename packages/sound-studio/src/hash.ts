const K = new Uint32Array(64),
  START = new Uint32Array(8);
{
  let n = 0;
  for (let p = 2; n < 64; p++) {
    let prime = true;
    for (let d = 2; d * d <= p; d++) if (p % d === 0) prime = false;
    if (!prime) continue;
    if (n < 8) START[n] = (Math.sqrt(p) % 1) * 2 ** 32;
    K[n++] = (Math.cbrt(p) % 1) * 2 ** 32;
  }
}
const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, "0")).join("");

/** Browsers hide crypto.subtle outside HTTPS, and a file must never be used unchecked. */
function slow(data: Uint8Array) {
  const h = START.slice(),
    w = new Int32Array(64),
    tail = new Uint8Array((((data.length + 72) >> 6) << 6) - ((data.length >> 6) << 6)),
    full = (data.length >> 6) << 6;
  tail.set(data.subarray(full));
  tail[data.length - full] = 0x80;
  const ends = new DataView(tail.buffer);
  ends.setUint32(tail.length - 8, Math.floor(data.length / 2 ** 29));
  ends.setUint32(tail.length - 4, (data.length << 3) >>> 0);
  const block = (b: Uint8Array, at: number) => {
    for (let i = 0; i < 16; i++, at += 4)
      w[i] = (b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!;
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!,
        y = w[i - 2]!;
      w[i] =
        (w[i - 16]! +
          (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) +
          w[i - 7]! +
          (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) |
        0;
    }
    let a = h[0]! | 0,
      c1 = h[1]! | 0,
      c2 = h[2]! | 0,
      d = h[3]! | 0,
      e = h[4]! | 0,
      f = h[5]! | 0,
      g = h[6]! | 0,
      z = h[7]! | 0;
    for (let i = 0; i < 64; i++) {
      const t =
          (z +
            (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) +
            ((e & f) ^ (~e & g)) +
            K[i]! +
            w[i]!) |
          0,
        u =
          ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) +
            ((a & c1) ^ (a & c2) ^ (c1 & c2))) |
          0;
      z = g;
      g = f;
      f = e;
      e = (d + t) | 0;
      d = c2;
      c2 = c1;
      c1 = a;
      a = (t + u) | 0;
    }
    [a, c1, c2, d, e, f, g, z].forEach((v, i) => {
      h[i] = h[i]! + v;
    });
  };
  for (let at = 0; at < full; at += 64) block(data, at);
  for (let at = 0; at < tail.length; at += 64) block(tail, at);
  const out = new DataView(new ArrayBuffer(32));
  h.forEach((v, i) => out.setUint32(i * 4, v));
  return hex(new Uint8Array(out.buffer));
}
export const sha256 = async (data: Uint8Array<ArrayBuffer>, subtle = globalThis.crypto?.subtle) =>
  subtle ? hex(new Uint8Array(await subtle.digest("SHA-256", data))) : slow(data);
