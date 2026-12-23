// Reads what an item's native controls say, and makes them say it again. A saved answer is only
// the words the reader saw, so a page the agent rewrote still shows what was chosen.

const SEPARATOR = " · ";
const MAX_LABEL_CHARS = 200;
const NOT_AN_ANSWER = /^(?:button|submit|reset|hidden|file|password|image)$/;

export const squash = (text, max) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const isSelect = (control) => control.tagName === "SELECT";
const isToggle = (control) => control.type === "radio" || control.type === "checkbox";

export const isAnswerControl = (node) =>
  node.matches("input,select,textarea") && !NOT_AN_ANSWER.test(node.type);
export const isTyped = (control) => !isSelect(control) && !isToggle(control);

const labelOf = (control) =>
  squash(control.labels?.[0]?.textContent, MAX_LABEL_CHARS) ||
  squash(control.getAttribute("aria-label") || control.value, MAX_LABEL_CHARS);

const wordsOf = (control) => {
  if (isSelect(control)) {
    return [...control.selectedOptions]
      .filter((option) => option.value !== "")
      .map((option) => option.text.trim());
  }
  if (isToggle(control)) return control.checked ? [labelOf(control)] : [];
  const typed = control.value.trim();
  return typed === "" ? [] : [typed];
};

export const answerOf = (controls) => controls.flatMap(wordsOf).join(SEPARATOR);

/** Puts the controls back the way the page was written. */
export const resetControls = (controls) => {
  for (const control of controls) {
    if (isSelect(control)) {
      for (const option of control.options) option.selected = option.defaultSelected;
    } else if (isToggle(control)) control.checked = control.defaultChecked;
    else control.value = control.defaultValue;
  }
};

/** Whether a control says something other than what the page was written with. */
export const isChanged = (control) =>
  isSelect(control)
    ? control.selectedIndex !==
      Math.max(
        0,
        [...control.options].findIndex((option) => option.defaultSelected),
      )
    : isToggle(control)
      ? control.checked !== control.defaultChecked
      : control.value !== control.defaultValue;

const stateOf = (control) =>
  isSelect(control)
    ? [...control.options].map((option) => option.selected)
    : isToggle(control)
      ? control.checked
      : control.value;

const setState = (control, state) => {
  if (isSelect(control)) {
    for (const [index, option] of [...control.options].entries()) option.selected = state[index];
  } else if (isToggle(control)) control.checked = state;
  else control.value = state;
};

const groupOf = (control) => (control.type === "radio" && control.name) || control;

/**
 * Makes the controls say `answer` again. Where the words could mean more than one choice (two
 * groups that share a label, a label that has since changed) it leaves the controls alone and
 * returns false.
 */
export const restoreAnswer = (controls, answer) => {
  const typed = controls.filter(isTyped);
  if (typed.length > 1 || (typed.length === 1 && controls.at(-1) !== typed[0])) return false;
  const before = controls.map(stateOf);
  const matched = new Set();
  const answered = new Set();
  let rest = answer;
  const take = (words) => {
    if (words === "" || (rest !== words && !rest.startsWith(words + SEPARATOR))) return false;
    rest = rest.slice(words.length + SEPARATOR.length);
    matched.add(words);
    return true;
  };
  for (const control of controls) {
    const group = groupOf(control);
    if (isSelect(control)) {
      for (const option of control.options) option.selected = false;
      for (const option of control.options) {
        if (option.value === "" || !take(option.text.trim())) continue;
        option.selected = true;
        answered.add(group);
        if (!control.multiple) break;
      }
    } else if (isToggle(control)) {
      control.checked = !answered.has(group) && take(labelOf(control));
      if (control.checked) answered.add(group);
    } else {
      control.value = rest;
      rest = "";
    }
  }
  const unsure = controls.some(
    (control) =>
      !answered.has(groupOf(control)) &&
      (isSelect(control)
        ? [...control.options].some((option) => matched.has(option.text.trim()))
        : isToggle(control) && matched.has(labelOf(control))),
  );
  if (rest === "" && !unsure && answerOf(controls) === answer) return true;
  for (const [index, control] of controls.entries()) setState(control, before[index]);
  return false;
};

/** The element after which something about the controls belongs: a card can go on long after them. */
export const controlBlock = (item, controls) => {
  let block = controls[0];
  while (block !== item && !controls.every((control) => block.contains(control))) {
    block = block.parentElement;
  }
  if (block === item && !controls.includes(item)) {
    block = controls.at(-1);
    while (block.parentElement !== item) block = block.parentElement;
  }
  return block.closest("label") ?? block;
};
