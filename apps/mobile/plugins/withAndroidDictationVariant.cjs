const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withStringsXml,
} = require("expo/config-plugins");

const VARIANT_LABELS = {
  plus: { en: "T3 Plus Dictation", iw: "הכתבה של T3 Plus" },
  lite: { en: "T3 Lite Dictation", iw: "הכתבה של T3 Lite" },
  development: { en: "T3 Code Dev Dictation", iw: "הכתבה של T3 Dev" },
  preview: { en: "T3 Code Preview Dictation", iw: "הכתבה של T3 Preview" },
  production: { en: "T3 Dictation", iw: "הכתבה של T3" },
};

const DICTATION_SERVICES = ["com.t3tools.dictation.DictationService"];
const DICTATION_ACTIVITIES = [
  "com.t3tools.dictation.DictationAssistActivity",
  "com.t3tools.dictation.DictationActivity",
];

function labelsForVariant(variant) {
  return VARIANT_LABELS[variant] ?? VARIANT_LABELS.production;
}

function removeDictationComponents(manifest) {
  manifest.manifest.$ = manifest.manifest.$ ?? {};
  manifest.manifest.$["xmlns:tools"] =
    manifest.manifest.$["xmlns:tools"] ?? "http://schemas.android.com/tools";
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const ensureRemoved = (key, names) => {
    const list = (application[key] = application[key] ?? []);
    for (const name of names) {
      const existing = list.find((entry) => entry?.$?.["android:name"] === name);
      if (existing) {
        existing.$["tools:node"] = "remove";
      } else {
        list.push({ $: { "android:name": name, "tools:node": "remove" } });
      }
    }
  };
  ensureRemoved("service", DICTATION_SERVICES);
  ensureRemoved("activity", DICTATION_ACTIVITIES);
  return manifest;
}

function upsertHebrewDictationLabel(xml, label) {
  const line = `  <string name="t3_dictation">${label}</string>`;
  if (!xml || !xml.includes("<resources")) {
    return `<resources>\n${line}\n</resources>\n`;
  }
  const existing = /<string\s+name="t3_dictation"[^>]*>[\s\S]*?<\/string>/;
  if (existing.test(xml)) {
    return xml.replace(existing, line.trim());
  }
  return xml.replace("</resources>", `${line}\n</resources>`);
}

function withAndroidDictationVariant(config, options = {}) {
  const variant = options.variant ?? "production";
  const labels = labelsForVariant(variant);

  config = withStringsXml(config, (mod) => {
    mod.modResults = AndroidConfig.Strings.setStringItem(
      [{ $: { name: "t3_dictation" }, _: labels.en }],
      mod.modResults,
    );
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    (mod) => {
      const dir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "values-iw",
      );
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "t3_dictation_variant.xml");
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      fs.writeFileSync(file, upsertHebrewDictationLabel(current, labels.iw), "utf8");
      return mod;
    },
  ]);

  if (variant === "lite") {
    config = withAndroidManifest(config, (mod) => {
      mod.modResults = removeDictationComponents(mod.modResults);
      return mod;
    });
  }

  return config;
}

withAndroidDictationVariant.labelsForVariant = labelsForVariant;
withAndroidDictationVariant.removeDictationComponents = removeDictationComponents;
withAndroidDictationVariant.upsertHebrewDictationLabel = upsertHebrewDictationLabel;

module.exports = withAndroidDictationVariant;
