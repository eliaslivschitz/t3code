import { describe, expect, it } from "vite-plus/test";

import withAndroidDictationVariant from "./withAndroidDictationVariant.cjs";

const { labelsForVariant, removeDictationComponents, upsertHebrewDictationLabel } =
  withAndroidDictationVariant;

describe("withAndroidDictationVariant", () => {
  it("distinguishes Plus, Lite, Dev, Preview, and Production dictation labels", () => {
    expect(labelsForVariant("plus")).toEqual({
      en: "T3 Plus Dictation",
      iw: "הכתבה של T3 Plus",
    });
    expect(labelsForVariant("lite")).toEqual({
      en: "T3 Lite Dictation",
      iw: "הכתבה של T3 Lite",
    });
    expect(labelsForVariant("development").en).toBe("T3 Code Dev Dictation");
    expect(labelsForVariant("production").en).toBe("T3 Dictation");
  });

  it("removes Android dictation IME and assist components from Lite manifests", () => {
    const manifest = {
      manifest: {
        $: {},
        application: [{ $: { "android:name": ".MainApplication" } }],
      },
    };
    const next = removeDictationComponents(manifest);
    expect(next.manifest.$["xmlns:tools"]).toBe("http://schemas.android.com/tools");
    const app = next.manifest.application[0];
    expect(app.service).toEqual([
      { $: { "android:name": "com.t3tools.dictation.DictationService", "tools:node": "remove" } },
    ]);
    expect(app.activity).toEqual([
      {
        $: {
          "android:name": "com.t3tools.dictation.DictationAssistActivity",
          "tools:node": "remove",
        },
      },
      {
        $: {
          "android:name": "com.t3tools.dictation.DictationActivity",
          "tools:node": "remove",
        },
      },
    ]);
    // Idempotent when applied twice.
    expect(removeDictationComponents(next).manifest.application[0].service).toHaveLength(1);
  });

  it("writes and updates Hebrew dictation label XML", () => {
    const created = upsertHebrewDictationLabel("", "הכתבה של T3 Plus");
    expect(created).toContain('<string name="t3_dictation">הכתבה של T3 Plus</string>');
    const updated = upsertHebrewDictationLabel(created, "הכתבה של T3 Lite");
    expect(updated).toContain('<string name="t3_dictation">הכתבה של T3 Lite</string>');
    expect(updated).not.toContain("T3 Plus");
  });
});
