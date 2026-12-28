---
name: thread-page-authoring
description: Create or maintain a persistent T3 Code thread page with thread_page_read and thread_page_update. Use when the user asks for a thread page or an existing page needs a meaningful update.
---

## Decide what belongs on the page

For an inline visual, use html_preview and html_render. Opening Overview or drafting an agent request does not authorize creating a page. For an existing page, update after a milestone, decision or changed requirement.

## Read once

Call thread_page_read. For a new page or redesign, include one template to get the built-in authoring guide and a complete starter.

- `{"template":"status"}` for a status matrix, decision, next steps and expandable evidence.
- `{"template":"comparison"}` for before and target cards, a comparison table, a recommendation and evidence.
- `{"template":"review"}` for a requirements matrix, dependency flow, decisions and evidence.

The returned html is the existing source. The template is a separate example. A missing source means Overview is the default. A failed read calls for recovery before writing.

## Lead with a visual

Every page is visual-first. The first screen states the outcome and shows one visual grounded in evidence. Pick it by the question the reader has.

| The reader asks                       | Component             | Needs                                              |
| ------------------------------------- | --------------------- | -------------------------------------------------- |
| What is done, failing or unchecked?   | `matrix`              | A named status, evidence and next check per row    |
| Which option, and why?                | `table`, `comparison` | The same criteria for every option, with sources   |
| What changed, and when?               | `timeline`            | Real dates                                         |
| What depends on what?                 | `flow`                | Actual steps in order                              |
| What must I notice or do?             | `callout`             | One heading and one action                         |
| How much, right now?                  | `metrics`             | Verified values with unit and source               |
| How do measured amounts compare?      | `bars`                | Verified values in one unit on one scale from zero |
| How did a measurement move over time? | `chart`               | Verified data points, repeated in the data table   |

Never invent metrics or percentages, and label a proposed target as a target. Without numbers, show labeled states and next actions.

## Structured sections

Request `{"components":["surface"]}` for a static A2UI v0.9.1 example. Place it inside the themed main alongside free HTML or snippets. Use plain HTML when shorter. Each block contains a single updateComponents message and an independent tree rooted at root (up to 128 unique nodes, one parent per child). Keep the exact script wrapper and JSON-escape less-than signs as `\u003c`. Use only literal text and the supported catalog. Card and Badge use shadcn-style HTML slots. Row wraps on phones. T3Steps and T3Evidence reuse page styling. No live bindings or actions.

## Mix components

Request only the pieces needed in the same read, for example `{"template":"status","components":["timeline","steps","flow"]}`. Use the returned HTML directly inside the template's main element. For custom documents include `<!--t3-page:v1-->` in head and wrap snippets in `<main class="t3-page">`. Preserve existing custom styles. Free HTML and inline SVG can sit between components.

- Start with summary and one visual, then the decision. Keep one page heading.
- Use decision to ask, one snippet per question. The reader's choice is saved on the page and reaches you in the words of its label, so write each label as a whole answer. Give a new question a new id: under an old id the reader sees their old choice.
- In matrix and callout, data-tone takes success, warning, destructive or info. The visible words must carry the status without the color.
- In metrics, keep the value and unit inside `<bdi dir="ltr">` and name the source on the card.
- In bars, set `--scale` on the group to the scale maximum and `--value` on each fill to the raw number shown beside it. State the scale in the caption. `--series` takes `--chart-1` to `--chart-6`.
- In chart, the starter line is empty. Compute its points from the values in the data table, write the title as the finding, and keep the table as the readable alternative.
- Wide tables scroll inside `t3-table-wrap`. Keep the wrapper and its caption.
- Use steps for verified, blocked and upcoming work. Keep status labels visible in text.
- Show progress only for measured counts with a known positive total. Set both numeric attributes and the visible counts.
- Put supporting checks and references in evidence. Translate labels, replace all placeholders and delete rows you have no evidence for.

## Compose

Read the user's requests in order, including later corrections. Reconcile them with actual results, linked Beads and remaining blockers. Explain uncertainty when the history is partial. Make the first screen useful to someone returning tomorrow. Cite the source of every measurement. Keep live inventories in Overview.

Use the reader's language and set lang and dir explicitly for mixed scripts. Keep the template marker inside head to opt into theme styling. Mix sections freely within .t3-page or supply self-contained HTML. Escape quoted material. Keep commands out of the terminal menu unless deliberately intended for the user to run.

## Verify and update

Always preview new layouts with html_preview at 390px dark and 760px light. The outcome and its visual must be visible first, and the page must not scroll sideways. Check contrast, wrapping, RTL and keyboard navigation. Confirm that every graphic has a text or table alternative and every measurement has a source. Resolve missing assets, placeholder text and console errors. Publish with thread_page_update using html or path. For small changes use edits with unique oldText and newText. On mismatch reread and preserve concurrent changes. Report the conclusion and unresolved decisions in chat.
