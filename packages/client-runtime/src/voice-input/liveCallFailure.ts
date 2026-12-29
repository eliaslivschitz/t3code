import { EnvironmentInternalError } from "@t3tools/contracts/environmentHttp";
import { LiveCallError } from "@t3tools/contracts/speech";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Schema from "effect/Schema";

import { liveProviderNames, type LiveProvider } from "./geminiLiveHistory.ts";

/** Why a call could not start, or ended without the caller hanging up. */
export type LiveCallFailure =
  | "pipeline"
  | LiveCallError["reason"]
  /** T3 could not reach the machine that hosts the thread. */
  | "unreachable"
  /** The provider closed the call over its settings, such as an unknown voice. */
  | "refused"
  /** The voice connection dropped and did not come back. */
  | "disconnected"
  /** Nobody spoke for so long that the caller must have forgotten the call. */
  | "quiet";

const isLiveCallError = Schema.is(LiveCallError);
const isEnvironmentInternalError = Schema.is(EnvironmentInternalError);

/** The reason a token request failed. Servers before `LiveCallError` only report an internal error. */
export function liveCallFailure(error: unknown): LiveCallFailure {
  if (isLiveCallError(error)) return error.reason;
  return isEnvironmentInternalError(error) ? "unavailable" : "unreachable";
}

/** Only a different key helps, so neither a retry nor a reconnect should keep trying. */
export function isLiveKeyFailure(failure: string): boolean {
  return failure === "missing-key" || failure === "rejected-key" || failure === "unreadable-key";
}

/** What went wrong, on which machine, and what to do about it. */
export function liveCallFailureText(
  failure: LiveCallFailure,
  call: { readonly provider: LiveProvider; readonly machine: string },
  resolve: M = mSource,
): string {
  const { machine } = call;
  const live = liveProviderNames[call.provider];
  const service = call.provider === "openai" ? "OpenAI" : "Gemini";
  switch (failure) {
    case "pipeline":
      return resolve(msg`Voice processing stopped. Check the assistant pipeline in Studio.`);
    case "missing-key":
      return resolve(
        msg`${{ machine }} has no ${{ service }} key, so ${{ live }} can't start. Add one in Settings → Live voice.`,
      );
    case "unreadable-key":
      return resolve(
        msg`The ${{ service }} key saved on ${{ machine }} can't be read. Save it again in Settings → Live voice.`,
      );
    case "rejected-key":
      return resolve(
        msg`${{ service }} rejected the key saved on ${{ machine }}. Replace it in Settings → Live voice.`,
      );
    case "rate-limit":
      return resolve(
        msg`${{ service }} is limiting calls with the key on ${{ machine }}. Wait a minute, or check the key's quota.`,
      );
    case "unavailable":
      return resolve(msg`${{ service }} isn't answering right now. Try again in a moment.`);
    case "unreachable":
      return resolve(msg`T3 couldn't reach ${{ machine }}. Call again once it's connected.`);
    case "refused":
      return resolve(
        msg`${{ live }} refused the call. Check the voice and language in Settings → Live voice.`,
      );
    case "disconnected":
      return resolve(msg`The call dropped and couldn't reconnect.`);
    case "quiet":
      return resolve(msg`The call ended after 15 minutes without a word.`);
  }
}
