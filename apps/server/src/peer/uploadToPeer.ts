import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

/** Sends a file from here to a linked environment as a pending upload. Returns its id there. */
export const uploadToPeer = Effect.fn("uploadToPeer")(function* <E = never>(
  scope: McpInvocationContext.McpInvocationScope,
  environmentId: EnvironmentId,
  file: { readonly path: string; readonly name: string; readonly mimeType: string },
  beforeSend?: (attachmentId: string) => Effect.Effect<void, E>,
) {
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  const bytes = yield* fileSystem
    .readFile(file.path)
    .pipe(Effect.mapError(() => failed("The file to send could not be read.")));
  const prepared = yield* forwarding.call(
    scope,
    AttachmentToolkit.tools.t3_attachment_prepare_upload,
    environmentId,
    {
      upload: {
        type: "file",
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: bytes.byteLength,
      },
    },
  );
  const { url } = yield* links
    .resolve(environmentId)
    .pipe(Effect.mapError((error) => failed(error.message)));
  if (beforeSend) yield* beforeSend(prepared.attachmentId);
  const response = yield* httpClient
    .execute(
      HttpClientRequest.post(`${url}${prepared.relativeUrl}`).pipe(
        HttpClientRequest.setBody(HttpBody.uint8Array(bytes, file.mimeType)),
      ),
    )
    .pipe(
      Effect.mapError(() =>
        // The request error names the signed upload URL, so it is left out.
        failed("The linked environment stopped answering mid-upload."),
      ),
    );
  if (response.status !== 204) {
    // The route answers a refusal with its reason as text.
    const detail = (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim();
    return yield* failed(
      `The linked environment refused the upload (HTTP ${response.status})${
        detail === "" ? "." : `: ${detail.slice(0, 300)}`
      }`,
    );
  }
  return prepared.attachmentId;
});
