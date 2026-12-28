import { initializeGT } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// English is the source text and the only UI language, so there is no catalog to load.
initializeGT({ defaultLocale: DEFAULT_LOCALE, locales: [...SUPPORTED_LOCALES] });
