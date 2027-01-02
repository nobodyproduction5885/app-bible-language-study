// A single source token can be split around supplied English words. Keep
// separate display ranges but count that token only once (Genesis 1:27).
export function verseLinks(book, chapter, verse, code) {
  const text = book.chapters[chapter]?.[verse] || "";
  const links = (book.word_links?.[chapter]?.[verse] || [])
    .filter(link => link[2] === code)
    .map(([start, end, , token]) => ({ start, end, token, text: text.slice(start, end) }));
  const tokens = [...new Set(links.map(link => link.token))];
  return { tid: book.translation.id, text, links, tokens };
}

export function phrases(line, css) {
  return line.tokens.map(token => line.links
    .filter(link => link.token === token && (!css || link.css === css))
    .map(link => link.text).join(" … ")).filter(Boolean);
}

// Token indexes belong to individual editions. Never join the editions on that
// index, a substring, or an English spelling. Use the same verse and code only.
export function studySource(state, { translationId, verse, index, code, word, start }) {
  const chapter = Number(state.chapter);
  const lines = [state.verseBook, state.companion].filter(Boolean)
    .map(book => verseLinks(book, chapter, verse, code));
  const own = lines.find(line => line.tid === translationId);
  const peer = lines.find(line => line.tid !== translationId);
  const position = own.tokens.indexOf(Number(index));
  const parts = own.links.filter(link => link.token === Number(index));
  const selected = parts.find(link => start == null || (link.start <= start && start < link.end));
  for (const link of parts) link.css = "sc-selected";
  let explanation = "";
  if (peer) {
    const name = peer.tid.toUpperCase();
    const matches = peer.tokens;
    if (!matches.length) {
      explanation = "No " + name + " wording is tagged " + code + " in this verse.";
    } else if (selected && own.tokens.length === matches.length) {
      for (const link of peer.links) {
        link.css = link.token === matches[position] ? "sc-match" : "sc-alternative";
      }
      if (matches.length > 1) {
        explanation = "Match " + (position + 1) + " of " + matches.length +
          " by reading order. Underlined alternatives share " + code + ".";
      }
    } else {
      for (const link of peer.links) link.css = "sc-match";
      explanation = "All " + name + " wording tagged " + code + " is highlighted. The tags do not establish a one-to-one match.";
    }
  }
  const ref = state.verseBook.book.name + " " + chapter + ":" + verse;
  return Object.freeze({ bookId: state.bookId, chapter, verse: Number(verse), ref, code,
    translationId, index: Number(index), word: selected?.text || word, lines, explanation,
    start: selected?.start, end: selected?.end });
}
