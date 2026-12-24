/** `vp pack` replaces this module with the bundled worker as text: a packed server has no sources. */
export const workerSource: string | URL = new URL("./worker.ts", import.meta.url);
