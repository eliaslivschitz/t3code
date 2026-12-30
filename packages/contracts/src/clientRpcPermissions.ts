import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthFilesystemWriteScope,
  AuthWhatsAppReadScope,
  AuthWhatsAppSendScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.whatsappSend]: AuthWhatsAppSendScope,
  // Whoever sees a pairing code can link their own phone as this account.
  [WS_METHODS.whatsappGatewayPairingCode]: AuthProvidersManageScope,
  [WS_METHODS.whatsappGatewayStart]: AuthProvidersManageScope,
  [WS_METHODS.whatsappGatewayDashboard]: AuthTerminalOperateScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpOAuthStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpOAuthComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpOAuthDisconnect]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.sharedChromeConnect]: AuthPreviewOperateScope,
  [WS_METHODS.sharedChromeDisconnect]: AuthPreviewOperateScope,
  [WS_METHODS.sharedChromeApproveOrigin]: AuthPreviewOperateScope,
  [WS_METHODS.sharedChromeRevokeOrigin]: AuthPreviewOperateScope,
  [WS_METHODS.sharedChromeResolveApproval]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  // Moves personal skills between the library and trash.
  [WS_METHODS.skillsDelete]: AuthFilesystemWriteScope,
  [WS_METHODS.skillsSyncImport]: AuthFilesystemWriteScope,
  [WS_METHODS.skillsConsolidate]: AuthFilesystemWriteScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.topGitLinkThreads]: AuthSourceControlWriteScope,
  [WS_METHODS.topGitUnlinkThreads]: AuthSourceControlWriteScope,
  [WS_METHODS.decisionEngineDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.beadsInitialize]: AuthOrchestrationOperateScope,
  [WS_METHODS.beadsRestart]: AuthOrchestrationOperateScope,
  [WS_METHODS.beadsOwnerAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.beadsBranchAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.runStallWatchdogNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.lifecycleHooksCancelRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.clearStallWatchdogHistory]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadPageInteract]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadPageFlush]: AuthOrchestrationOperateScope,
  // Checking runs a model on this environment's providers.
  [WS_METHODS.threadsCheckResponseTime]: AuthOrchestrationOperateScope,
  [WS_METHODS.userQuestionsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.userQuestionsBackfill]: AuthOrchestrationOperateScope,
  [WS_METHODS.cameraTakesListVault]: AuthOrchestrationOperateScope,
  [WS_METHODS.cameraTakesCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.cameraTakesReadEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.cameraTakesRetranscribe]: AuthOrchestrationOperateScope,
  [WS_METHODS.cameraTakesDeliverEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.magicComposerAssess]: AuthOrchestrationOperateScope,
  [WS_METHODS.magicComposerDeliver]: AuthOrchestrationOperateScope,
  [WS_METHODS.magicComposerCandidate]: AuthOrchestrationOperateScope,
  [WS_METHODS.magicComposerPrepareNew]: AuthOrchestrationOperateScope,
  [WS_METHODS.magicComposerBacktest]: AuthSettingsWriteScope,
  [WS_METHODS.magicComposerHistory]: AuthSettingsWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  // Organizing runs a model on this environment's providers; all three retag threads.
  [WS_METHODS.projectsOrganizeTopics]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsRenameTopic]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsSetTopic]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.studioCanvasesPut]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksThreadSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Unsaved settings choose the accounts and models that run, as saving them would.
  if (
    method === WS_METHODS.magicComposerAssess &&
    Predicate.hasProperty(input, "settings") &&
    input.settings !== undefined
  ) {
    return [AuthOrchestrationOperateScope, AuthSettingsWriteScope];
  }
  // The names of the conversations it weighed come along.
  if (
    method === WS_METHODS.magicComposerBacktest ||
    method === WS_METHODS.magicComposerHistory ||
    method === WS_METHODS.magicComposerSubscribeRuns
  ) {
    return [AuthSettingsWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksThreadSend) {
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
  }
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  if (method === WS_METHODS.whatsappGatewayDashboard) {
    return [
      AuthWhatsAppReadScope,
      AuthWhatsAppSendScope,
      AuthProvidersManageScope,
      AuthTerminalOperateScope,
    ];
  }
  // Linking a phone hands over the account, so it takes WhatsApp access as well as provider control.
  if (
    method === WS_METHODS.whatsappGatewayPairingCode ||
    method === WS_METHODS.whatsappGatewayStart
  ) {
    return [AuthWhatsAppReadScope, AuthProvidersManageScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
