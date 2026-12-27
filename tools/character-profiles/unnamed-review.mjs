// These local BSB passages were read for the function of their person phrases.
// The lookup classifies a span. It never establishes a new canonical identity.
const genericCases = new Set();
for (const [chapter, verses] of [
  ["exodus:21","7 14 20 22 26 33 35"],["exodus:22","1 5 7 10 14 16"],
  ["leviticus:13","29 38 40"],["leviticus:15","8 11 13 16 18 19 24 25 28"],["leviticus:19","20"],
  ["leviticus:20","10 11 12 13 14 15 16 17 18 20 21"],["leviticus:22","21"],["leviticus:24","17"],
  ["leviticus:25","26 29"],["leviticus:27","14 16 22 31"],["numbers:5","6 8 28"],["numbers:6","2"],
  ["numbers:9","13"],["numbers:27","8"],["numbers:30","2 3 6 10"],
  ["deuteronomy:21","18 22"],["deuteronomy:22","13 22 25 28"],["deuteronomy:24","1 5 7"],["deuteronomy:25","7"],
  ["matthew:22","24"],["luke:20","28"]
]) {
  for (const n of verses.split(" ")) genericCases.add(chapter + ":" + n);
}
const comparisons = new Set(["exodus:33:11","leviticus:25:53","deuteronomy:1:31","deuteronomy:8:5",
  "proverbs:16:7","proverbs:29:12","luke:6:48","luke:6:49","james:1:23","james:2:2"]);
const parablePeople = new Set(["matthew:13:24","matthew:13:44","matthew:18:12","matthew:25:14"]);
const explicitNames = new Map([
  ["genesis:38:1","Hirah"],["judges:13:2","Manoah"],["judges:17:1","Micah"],["ruth:1:2","Elimelech"],
  ["1_samuel:1:1","Elkanah"],["1_samuel:17:12","Jesse"],["2_samuel:17:25","Ithra"],["2_samuel:20:21","Sheba"],
  ["1_kings:11:26","Zeruah"],["2_kings:23:11","Nathan-melech"],["ezra:5:14","Sheshbazzar"],
  ["matthew:9:9","Matthew"],["matthew:27:32","Simon"],["matthew:27:57","Joseph"],["mark:15:7","Barabbas"],
  ["luke:1:27","Joseph"],["luke:10:38","Martha"],["luke:19:2","Zacchaeus"],["luke:22:47","Judas"],
  ["john:11:1","Lazarus"],["acts:5:1","Ananias"],["acts:7:58","Saul"],["acts:8:9","Simon"],
  ["acts:9:11","Saul"],["acts:9:12","Ananias"],["acts:9:33","Aeneas"],["acts:10:1","Cornelius"],
  ["acts:10:5","Simon"],["acts:12:13","Rhoda"],["acts:16:14","Lydia"],["acts:17:34","Damaris"],
  ["acts:22:12","Ananias"],["acts:27:1","Julius"]
]);
export function reviewedPhraseKind(ref, text, match) {
  if (genericCases.has(ref)) return "generic_legal_case";
  if (comparisons.has(ref)) return "generic_example";
  if (parablePeople.has(ref)) return "parable";
  const after = text.slice(match.index + match[0].length);
  if (ref === "proverbs:9:13" && /^ named Folly\b/u.test(after)) return "personification";
  const label = explicitNames.get(ref);
  if (label) {
    const named = /^(?:(?: from [\p{L}-]+,?)? (?:named|called)|[’']s name was) ([\p{L}-]+)/u.exec(after);
    if (named?.[1] === label) return "named_in_passage";
  }
  return null;
}
