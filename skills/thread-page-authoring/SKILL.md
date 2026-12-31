---
name: thread-page-authoring
description: Create or maintain a persistent T3 Code thread page (v2) with thread_page_read and thread_page_update. Use when the user asks for a thread page or an existing page needs a meaningful update.
---

## Decide what belongs on the page

For an inline one-off visual or chart, use `html_preview` and `html_render`. Opening Overview or drafting a prompt does not authorize creating a thread page. Keep an existing page current only after a real milestone, decision, or changed requirement — skip unchanged updates and prune stale rows.

## Read first (full, outline, or section)

Always call `thread_page_read` before writing.

- When **no page exists yet**, `thread_page_read` automatically returns the v2 authoring guide and the `status` starter (or pass `template` explicitly to pick another starter).
- On **large existing pages**, use `{"view":"outline"}` to inspect `data-t3-section` ids and byte sizes, or `{"section":"<id>"}` to inspect one section before making targeted `edits`.
- Save the returned `revision` and pass it as `baseRevision` on `thread_page_update` so concurrent edits are never silently overwritten.
- Never rewrite an existing legacy `<!--t3-page:v1-->` or bespoke custom page unless the user explicitly asks for a redesign — apply targeted `edits` instead.

## Pick one mode and one template

Every new page MUST declare `<!--t3-page:v2-->` in `<head>`, explicit `lang` and `dir` on `<html>`, and `<main class="t3-page" data-mode="document|hub|app">`.

| Mode       | Templates                                                  | When to use                                                                                                                                             |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document` | `status`, `review`, `comparison`, `plan`, `debug`, `media` | Editorial briefing, status feed, review, comparison, rollout plan, root-cause debug, or media showcase (760px measure, calm spacing, scannable blocks). |
| `hub`      | `hub`                                                      | Multi-thread control center, Q&A / research index, or searchable catalog (980px width, tabs, search, filter chips, show-more).                          |
| `app`      | `app`                                                      | Working interactive tool, live sandbox, or calculator (1160px width, compact top bar, stage + control surface, zero filler prose).                      |

## Lead with a visual

Every `document` and `hub` page is visual-first: the first screen leads with the outcome and one evidence-backed visual, then any decision or next action.

| The reader asks                       | Component                           | Needs                                                         |
| ------------------------------------- | ----------------------------------- | ------------------------------------------------------------- |
| What is done, failing or unchecked?   | `matrix`                            | Named status, evidence, and next check per row                |
| Which option, and why?                | `table`, `comparison`               | Same criteria for every option, with sources                  |
| What changed, and when?               | `timeline`, `feed`                  | Real dates and concise plain-language summaries               |
| What depends on what?                 | `flow`                              | Actual steps in order                                         |
| What must I notice or do?             | `callout`, `decision`               | One heading, one action, and optional free text               |
| How much, right now?                  | `metrics`                           | Verified values with unit and source                          |
| How do measured amounts compare?      | `bars`                              | Verified values in one unit on one scale from zero            |
| How did a measurement move over time? | `chart`                             | Verified points repeated in the data table                    |
| Which threads or items match?         | `tabs`, `collection`, `thread-list` | Built-in progressive runtime (no custom JS needed)            |
| Let me watch/listen or inspect media  | `media`, `gallery`                  | Local audio/video paths (auto-externalized to streaming URLs) |

Never invent metrics or percentages. Label proposed targets as targets. Without verified numbers, show labeled states and next actions.

## Use built-in components and progressive runtime

Request only the components you need in the same `thread_page_read` call (for example `{"template":"hub","components":["tabs","collection","thread-list","decision"]}`). T3 Code automatically injects the v2 stylesheet and — only when your page uses interactive attributes or `<audio>`/`<video>` — the small progressive runtime:

- **Tabs (`data-t3-tabs`)**: accessible RTL-aware tablists with arrow/Home/End keyboard navigation and automatic active-tab persistence across reloads.
- **Search, filter chips & pagination (`data-t3-collection`)**: instant search (`data-t3-search`), OR/AND filter chips (`data-t3-filter`), live result counter (`data-t3-count`), reset button (`data-t3-reset`), and show-more (`data-t3-more`).
- **Sortable tables (`table[data-t3-sortable]`)**: accessible `aria-sort` header buttons with numeric/text sorting.
- **Coordinated media (`<audio>` / `<video>`)**: playing one player pauses the others. Point `<video>` / `<audio>` / `<source>` `src` at an authorized local file path (up to 50 MB); `thread_page_update` automatically stores it as a managed on-demand streaming asset (`t3-page-media://`) instead of bloating the HTML with base64.
- **Decisions (`decision`)**: one `data-t3-item` per question with unique non-`page` IDs, clear whole-answer radio labels (never pre-checked), and a trailing `<textarea>` for free-text notes/alternatives. Always give a new question a new `data-t3-item` ID. Add `data-t3-blocking` only to a question your work cannot go on without: T3 then asks it in the chat too, so do not ask it there yourself.
- **A2UI (`surface`)**: available on explicit request for static A2UI v0.9.1 cards; prefer native v2 semantic HTML when shorter.

## Phone-first & Hebrew/RTL craft

- Write short, plain headings in the reader's language (avoid raw filenames, commit hashes, or branch slugs in headings).
- Use CSS theme tokens (`var(--t3-*)`); never hardcode `#fff`/`#000` page backgrounds, never use `vh`/`dvh`/`svh`/`lvh`, and never add continuously repainting animations.
- Wrap technical identifiers, URLs, and numbers in `<bdi dir="ltr">`.
- Keep all interactive targets >= 44px and inputs >= 16px so mobile Safari/Android never zoom awkwardly.
- Tag major sections with `data-t3-section="<slug>"` so future updates can read or edit one section cleanly.

## Verify and publish

1. Preview every new layout or major redesign with `html_preview` at **390px dark** and **760px light**. Confirm `overflowX === 0`, zero console errors, no missing images, crisp RTL wrapping, and the outcome + primary visual visible on the first screen.
2. Publish with `thread_page_update` using `html` or `path` for a new/redesigned page, or targeted `edits` + `baseRevision` for incremental updates. Fix any validation errors or high-signal diagnostics reported back.
3. Put the concise conclusion and open decisions in chat; keep the deep detail on the page.
