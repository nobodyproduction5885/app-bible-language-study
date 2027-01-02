"""Independently verify the installed Bible against both pinned data files."""
from collections import defaultdict, Counter
from decimal import Decimal
from itertools import groupby, zip_longest
import json
from pathlib import Path
import re
import unicodedata

if not __debug__:
    raise RuntimeError("Assertions required")
home = Path(__file__).resolve().parents[2]
data = home / "Berean" / "data"


def read(name):
    return json.loads((data / name).read_text(encoding="utf-8"))


def raw_rows():
    with (home / "sources/bsb_tables.tsv").open(encoding="utf-8-sig") as table:
        next(table)
        for line in table:
            row = line.rstrip("\r\n").split("\t")
            if row[12].strip():
                ref = row[12].strip()
            yield ref, row


def expected_cards(group):
    ordered = []
    for ref, row in group:
        if not row[5]:
            continue
        language = row[4].lower()
        order = Decimal(row[1] if language == "greek" else row[0])
        strongs = "G"+row[11] if row[11] else "H"+row[10] if row[10] else ""
        words = " ".join(re.sub("<[^>]*>", " ", row[18]).split())
        gloss = "" if words in ("-", ". . .", "vvv", "( vvv", "(vvv") else words
        ordered.append((order, [row[5], row[7], row[8], strongs,
                                int(strongs[1:]) if strongs else None,
                                gloss, "", language, row[9]]))
    return [[pos, *row] for pos, (_, row) in enumerate(sorted(ordered), 1)]


def terms(text):
    flattened = "".join(c for c in unicodedata.normalize("NFKD", text)
                        if not unicodedata.category(c).startswith("M"))
    return re.findall("[a-z0-9]+", flattened.lower())


def check_dictionaries(usages, totals):
    codes = set()
    for language in ("hebrew", "greek"):
        text = (home / f"sources/strongs-{language}-dictionary.js").read_text(encoding="utf-8")
        raw = json.loads(text[text.index("{"):text.rindex("}")+1])
        expected = set(raw)
        for chunk in (data / "lexicon" / language).glob("*.json"):
            entries = json.loads(chunk.read_text(encoding="utf-8"))["entries"]
            for code, entry in entries.items():
                expected.remove(code)
                codes.add(code)
                original = raw[code]
                assert entry["strong_code"] == code and entry["language"] == language
                assert entry["original_word"] == original["lemma"]
                assert entry["transliteration"] == original.get("translit", original.get("xlit", ""))
                assert entry["pronunciation"] == original.get("pron", "")
                assert entry["derivation"] == original.get("derivation", "").strip()
                assert entry["short_definition"] == (original.get("strongs_def", "").strip() or entry["derivation"])
                assert entry["kjv"] == original.get("kjv_def", "").strip()
                assert entry["uses"] == usages.get(code, []), code
                assert entry["occurrences"] == sum(len(row[3]) for row in entry["uses"]), code
                totals["occurrences"] += entry["occurrences"]
        assert not expected
    assert set(usages) <= codes
    totals.update(dictionary_entries=len(codes), unique_codes=len(usages))
    assert (len(codes), len(usages), totals["occurrences"]) == (14197, 13876, 437587)


def check_links(ref, text, links, tokens):
    end = 0
    actual = defaultdict(list)
    for a, b, code, index in links:
        assert 0 <= end <= a < b <= len(text), ref
        end = b
        assert code and tokens[index-1][4] == code, ref
        actual[index].extend(re.findall(r"[^\W_]+", text[a:b].lower()))
    for index, *rest in tokens:
        wording = re.sub(r"\[[^]]*\]", " ", rest[5])
        expected = re.findall(r"[^\W_]+", wording.lower()) if rest[3] else []
        assert expected == actual.get(index, []), (ref, index, expected, actual.get(index))


def check():
    raw = (home / "sources/bsb.txt").read_text(encoding="utf-8-sig").splitlines()[3:]
    tables = groupby(raw_rows(), key=lambda item: item[0])
    rows = iter(zip_longest(raw, tables))
    totals = Counter()
    usages = defaultdict(list)
    for book in read("manifest.json")["books"]:
        key = book["id"] + ".json"
        label = "Psalm" if book["name"] == "Psalms" else book["name"]
        book_data = read("verses/bsb/" + key)
        verses = book_data["chapters"]
        cards = read("interlinear/books/" + key)["chapters"]
        postings = defaultdict(list)
        assert list(verses) == list(cards)
        totals["books"] += 1
        for ch, chapter in verses.items():
            totals["chapters"] += 1
            assert list(chapter) == list(cards[ch])
            for v, text in chapter.items():
                ref = f"{label} {ch}:{v}"
                line, (verse_id, group) = next(rows)
                assert verse_id == ref and line == ref + "\t" + text, ref
                group = list(group)
                assert expected_cards(group) == cards[ch][v], ref
                uses = defaultdict(list)
                for _, row in group:
                    if row[10] or row[11]:
                        code = "G"+row[11] if row[11] else "H"+row[10]
                        uses[code].append(row[5])
                for code, forms in uses.items():
                    usages[code].append([book["number"], int(ch), int(v), forms])
                links = book_data["word_links"][ch][v]
                check_links(ref, text, links, cards[ch][v])
                totals["links"] += len(links)
                totals["references"] += 1
                totals["blank"] += int(not text)
                totals["cards"] += len(cards[ch][v])
                for term in terms(text):
                    totals["postings"] += 1
                    postings[term].append([ch, v])
        assert postings == read("search/verses/bsb/" + key)["terms"], key
    assert next(rows, None) is None
    assert totals["references"] == 31102 and totals["cards"] == 443625
    check_dictionaries(usages, totals)
    print("All verses, cards, search postings, links, entries and uses match.", dict(totals))


if __name__ == "__main__":
    check()
