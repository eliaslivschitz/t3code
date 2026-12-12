function patchOnce(contents, { marker, find, replace, what, plugin }) {
  if (contents.includes(marker)) return contents;
  const next = contents.replace(find, replace);
  if (next === contents) {
    throw new Error(
      `${plugin}: could not ${what}; the Expo template changed, so update plugins/${plugin}.cjs`,
    );
  }
  if (!next.includes(marker)) {
    throw new Error(`${plugin}: ${what} did not leave its marker "${marker}"`);
  }
  return next;
}

module.exports = patchOnce;
