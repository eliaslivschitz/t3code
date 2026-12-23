import { getClientSettings } from "../hooks/useSettings";

/** The words of this device's dictionary, within what one correction request takes. */
export const readCorrectionTerms = (): readonly string[] =>
  getClientSettings()
    .speechCustomWords.flatMap((entry) => [entry.term, ...entry.aliases])
    .map((term) => term.trim())
    .filter((term) => term.length > 0 && term.length <= 80)
    .slice(0, 40);
