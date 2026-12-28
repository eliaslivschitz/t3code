import { promptLinkDeepLink } from "@t3tools/shared/promptLinks";

import { liteConnectionErrorKey } from "../connection/litePair";

export interface PlusPromptLinkModule {
  /** Missing in a T3 Lite installed before it could hand links to T3Code+. */
  readonly openPromptLink?: (url: string) => Promise<void>;
}

export async function openPromptLinkInPlus(
  plus: PlusPromptLinkModule | null,
  appPath: string,
): Promise<"opened" | "lite-outdated" | "plus-missing" | "failed"> {
  if (!plus?.openPromptLink) return "lite-outdated";
  try {
    await plus.openPromptLink(promptLinkDeepLink(appPath));
    return "opened";
  } catch (error) {
    return liteConnectionErrorKey(error) === "plus_missing" ? "plus-missing" : "failed";
  }
}
