// Only an explicit selection carries a key. Never infer intent from message text.
export type HostOption = { name: string; slug: string; key: string };
export type SelectionMark = { start: number; slug: string; key: string };
export type HostRange = { start: number; slug: string };

export function intact(text: string, { start, slug }: HostRange) {
  return Number.isInteger(start) && start >= 0 && text.startsWith('@' + slug, start)
    && (!start || /[\s([{“‘]/u.test(text[start - 1]))
    && !/^[\p{L}\p{N}\p{M}_-]/u.test(text.slice(start + slug.length + 1));
}

// Translate intact ranges across edits. Replaced or pasted tokens stay plain.
export function editMarks(before: string, after: string, marks: SelectionMark[], caret: number) {
  // Prefer the actual suffix after the input caret. A maximal shared prefix
  // alone misidentifies which of two identical adjacent handles was pasted.
  const tail = after.length - caret;
  const originalEnd = before.length - tail;
  let left = 0, right = 0;
  if (originalEnd >= 0 && before.slice(originalEnd) === after.slice(caret)) {
    right = tail;
  }
  while (left < Math.min(before.length,after.length)-right && before[left] === after[left]) left++;
  while (right < Math.min(before.length, after.length) - left &&
    before.at(-right - 1) === after.at(-right - 1)) right++;
  return marks.flatMap(m => {
    if (m.start + m.slug.length + 1 <= left) return [m];
    if (m.start >= before.length - right) return [{ ...m, start: m.start + after.length - before.length }];
    return [];
  }).filter(m => intact(after, m));
}

export function mentionQuery(text: string, caret: number) {
  if (caret < 0 || /^[\p{L}\p{N}\p{M}_-]/u.test(text.slice(caret))) return null;
  const match = /(?:^|[\s([{“‘])@([^@\n]{0,96})$/u.exec(text.slice(0, caret));
  return match ? { start: caret - match[1].length - 1, query: match[1] } : null;
}

export function matchesHost(option: HostOption, query: string) {
  const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s_-]+/gu, ' ');
  return [option.name, option.slug].some(value => fold(value).includes(fold(query)));
}
