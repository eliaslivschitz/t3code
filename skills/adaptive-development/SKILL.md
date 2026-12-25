---
name: adaptive-development
description: Use when the user asks for adaptive development, or when a development task matches a published Studio method and benefits from revisiting the plan as evidence changes. Plan just the next step, preserve ownership and report progress across interruptions.
---

# Adaptive development

Check the original goal, later corrections, workspace, permissions and current owner. Check for a run or Bead already doing this work. Continue it when possible. Never start a nested workflow from a workflow step.

## Choose a method

1. Honor the user's pipeline and version. If a named choice is missing, report it. Do not substitute another method.
2. Otherwise inspect the development canvases with `t3_studio` list and read. Compare the task with the published descriptions. Use the exact matching description as `matchedDescription`. A draft is not a release. Ask for a choice if several methods fit.
3. For the default adaptive method use pipeline `adaptive-development`. Its starting stages are plan, execute, reassess and verify. The server follows the selected graph, including its revision routes.

## Start or continue

Use a workflow only when authorized for this task and enabled on the selected server. Do not change settings, install definitions or publish a draft. If unavailable, explain the limitation and use the same method in this thread within the user's permissions.

Call `t3 workflow start t3-adaptive-development --input <json> --key <key>` with the current project ID or absolute project folder and the user's goal. Pass JSON as one argument using the shell's safe argument handling. Example input for an explicit selection:

```json
{
  "project": "project-1",
  "goal": "Verify the import fix",
  "pipeline": "adaptive-development",
  "version": 1
}
```

Omit the version for the latest publication. For description selection replace both `pipeline` and `version` with `matchedDescription`. Use one stable key per request, including retries. Save the returned run ID with the task. Check `t3 workflow show <run>` before resuming or reporting completion. Use `t3 workflow resume <run>` after resolving a paused step. Report outstanding questions and respect cancellation.

## Optional parallel work

Keep work sequential unless the user explicitly approves splitting it. Only then add `approvedBranches` with `maxParallel` and a `tasks` array. Give each task a unique `id`, a self-contained `brief` and earlier task IDs in `dependsOn`. Use disjoint assignments in the project checkout.

1. Keep a named worker as the sole `owner` with `id`, `instanceId` and `model`. When the user authorizes a choice, supply `candidates` instead, using the same fields and unique IDs in fallback order. Check `orchestrator_capabilities` for available models. Never expand the approved list. If no approved worker is available, wait for the workflow's retry question.
2. Use advice only for open choices and only when the tool and sharing the required input are authorized. For open routing, reuse an existing consultation or call `t3_magic_compose` once with `consultOnly: true` and the original request. Skip it if that would disclose sensitive content. Match proposed tasks unambiguously to approved branches. Stop and reconcile any prior, partial or uncertain delivery, hold or approval request before starting work. Never send twice.
3. If a choice still needs judgment, `t3_decide` can compare the approved candidates. Pass only relevant constraints in `state`. Key each `choice` question by branch ID and its `criteria` by candidate ID. Never ask a model to grant permissions. Omit unavailable advice. The scheduler checks the configured engine, confidence, availability and workload, then prefers a reliable choice, a matching composer recommendation, or the first available approved candidate.

Copy only the relevant result fields into `approvedBranches`. The optional fields below illustrate the shape for a branch named `tests`. Use actual results, preserve the consultation disposition if present, and omit traces, targets, settings, secrets and tool inputs.

```json
{
  "composer": {
    "status": "consulted",
    "tasks": [
      {
        "id": "tests",
        "status": "proposed",
        "confidence": 0.93,
        "modelSelection": { "instanceId": "local", "model": "example" }
      }
    ]
  },
  "decision": {
    "engine": "jev",
    "answers": { "tests": { "type": "choice", "choice": "worker-b", "confidence": 0.91 } }
  }
}
```

The first execution stage schedules the approved tasks. The coordinator must see all their results before reviewing them. A paused worker still owns its branch. Resolve the blocker and resume the same run, or report cancellation. Keep code completion, integration, tests and release status separate.

## At each milestone

1. Recheck the user's goal and corrections against the evidence. Detail only the next step and its acceptance check. Keep later branches provisional.
2. Look up the Bead before creating or claiming one. Track only the authorized work. Preserve other owners, dependencies and waits. Record the result and what remains.
3. When a Thread Page is authorized, read it first. Update the existing tree at a decision, branch, wait, handoff, resumption and before the final report. Capture what changed, why, who owns it, evidence and next action. Preserve prior decisions and reader feedback. Never record private reasoning or secrets.
4. A turn ending is not evidence of completion. Verify the result, name any unverified surface and close only finished work. If a tool is unavailable, say which record could not be updated.
