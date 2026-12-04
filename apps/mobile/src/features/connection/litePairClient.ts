import { requireOptionalNativeModule } from "expo";

const REQUEST_TIMEOUT_MS = 35_000;

interface LitePairModule {
  requestPairing(environmentId: string): Promise<string>;
}

export function requestPlusPairing(environmentId: string): Promise<string> {
  const mod = requireOptionalNativeModule<LitePairModule>("T3LitePair");
  if (!mod) {
    return Promise.reject(Object.assign(new Error("cancelled"), { code: "PLUS_MISSING" }));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error("timeout"), { code: "PLUS_REFUSED" }));
    }, REQUEST_TIMEOUT_MS);
    mod.requestPairing(environmentId).then(
      (url) => {
        clearTimeout(timer);
        resolve(url);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
