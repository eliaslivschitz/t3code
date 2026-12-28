import { createContext } from "react";

/**
 * Opens a prompt link clicked inside the app, given its path from `promptLinkAppPath`. The full
 * app, its Fold cover and Lite each answer it their own way.
 */
export const PromptLinkOpenerContext = createContext<(appPath: string) => void>(() => {});
