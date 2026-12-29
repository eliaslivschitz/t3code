import { EnvironmentId, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppConversationReference,
  WhatsAppHistoryInput,
  WhatsAppMessage,
  WhatsAppSendInput,
  WhatsAppError,
} from "@t3tools/contracts/whatsapp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { PersonalWhatsApp } from "../../../whatsapp/PersonalWhatsApp.ts";
import * as Invocation from "../../McpInvocationContext.ts";

const common = {
  dependencies: [PersonalWhatsApp, Invocation.McpInvocationContext],
  failure: Schema.Union([WhatsAppError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
};

export const WhatsAppToolkit = Toolkit.make(
  Tool.make("whatsapp_chats", {
    ...common,
    description: "List chats for this thread's authorized WhatsApp account, 50 per page.",
    parameters: Schema.Struct({ offset: Schema.optionalKey(NonNegativeInt) }),
    success: Schema.Struct({
      environmentId: EnvironmentId,
      ...WhatsAppAccount.fields,
      chats: Schema.Array(WhatsAppChat),
    }),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("whatsapp_history", {
    ...common,
    description:
      "Read the attached WhatsApp conversation using its exact environment, account and chat identifiers. For older messages pass the last message id as after.",
    parameters: Schema.Struct({
      ...WhatsAppConversationReference.fields,
      after: WhatsAppHistoryInput.fields.after,
    }),
    success: Schema.Array(WhatsAppMessage),
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("whatsapp_draft", {
    ...common,
    dependencies: [...common.dependencies, ThreadManagementService],
    description:
      "Prepare a text draft for the user to review in the specified WhatsApp conversation. Only the user can send it.",
    parameters: Schema.Struct({
      ...WhatsAppConversationReference.fields,
      text: WhatsAppSendInput.fields.text,
    }),
    success: Schema.String,
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
