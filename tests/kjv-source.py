"""Independently compare the installed KJV to the archived USFX without running its importer."""
from collections import Counter, defaultdict
from html import unescape
from pathlib import Path
from zipfile import ZipFile
import json
import re
import unicodedata

if not __debug__:
    raise RuntimeError("Assertions required")
home = Path(__file__).resolve().parents[2]
data = home / "Berean" / "data"


def read(name):
    return json.loads((data / name).read_text(encoding="utf-8"))


def clean(xml):
    raw = re.sub(r"<f .*?</f>", "", xml, flags=re.S)
    return " ".join(unescape(re.sub(r"<[^>]+>", "", raw)).replace("¶", " ").split())


def terms(text):
    flattened = "".join(c for c in unicodedata.normalize("NFKD", text)
                        if not unicodedata.category(c).startswith("M"))
    return re.findall("[a-z0-9]+", flattened.lower())


def check():
    with ZipFile(home / "sources/eng-kjv2006_usfx.zip") as archive:
        src = archive.read("eng-kjv2006_usfx.xml").decode("utf-8-sig")
    books = re.findall(r'<book id="(\w+)">(.*?)</book>', src, re.S)
    canon = read("manifest.json")["books"]
    assert len(books) == len(canon) == 66
    totals = Counter()
    uses = defaultdict(list)
    for meta, (usfm, book) in zip(canon, books, strict=True):
        key = meta["id"]+".json"
        text = read("verses/kjv/"+key)
        bsb = read("verses/bsb/"+key)
        assert text["book"] == bsb["book"] == meta
        assert text["translation"]["id"] == "kjv"
        assert list(text["chapters"]) == list(bsb["chapters"])
        seen = set()
        postings = defaultdict(list)
        for ch, chapter in re.findall(r'<c id="(\d+)" />(.*?)(?=<c id=|\Z)', book, re.S):
            heading = re.search(r'<d [^>]*>(.*?)</d>', chapter, re.S)
            if heading:
                totals["titles"] += 1
                assert len(clean(heading[1])) == text["titles"][ch]
            assert list(text["chapters"][ch]) == list(bsb["chapters"][ch])
            totals["chapters"] += 1
            for v, bcv, xml in re.findall(r'<v id="(\d+)" bcv="([^"]+)" />(.*?)<ve />', chapter, re.S):
                assert bcv == f"{usfm}.{ch}.{v}" and bcv not in seen
                seen.add(bcv)
                if heading and v == "1":
                    xml = heading[1]+" "+xml
                english = text["chapters"][ch][v]
                assert english and clean(xml) == english, bcv
                tags = re.findall(r'<w s="([HG])(\d+)">([^<]*)</w>', xml)
                links = text["word_links"][ch][v]
                assert len(tags) == len(links), bcv
                by_code = Counter()
                end = 0
                for i, ((prefix, num, word), (a, b, code, index)) in enumerate(zip(tags, links, strict=True), 1):
                    assert code == prefix+str(int(num)) and i == index
                    assert end <= a < b <= len(english) and english[a:b] == clean(word), bcv
                    by_code[code] += 1
                    end = b
                for code, n in by_code.items():
                    uses[code].append([meta["number"], int(ch), int(v), n])
                for term in terms(english):
                    postings[term].append([ch, v])
                    totals["postings"] += 1
                totals["verses"] += 1
                totals["tags"] += len(tags)
        assert postings == read("search/verses/kjv/"+key)["terms"], key
    forms = read("kjv/dictionary-forms.json")
    assert set(uses) == set(forms)
    checked = set()
    for chunk in (data / "lexicon").glob("*/*.json"):
        for code, entry in json.loads(chunk.read_text(encoding="utf-8"))["entries"].items():
            assert entry["kjv_uses"] == uses.get(code, []), code
            assert entry["kjv_occurrences"] == sum(row[3] for row in entry["kjv_uses"])
            if code in forms:
                assert forms[code][:2] == [entry["original_word"], entry["transliteration"]]
                checked.add(code)
    assert checked == set(uses) and len(checked) == 14057
    assert totals == dict(titles=116, chapters=1189, verses=31102, tags=349308, postings=793342)
    print("KJV USFX, both reference sets, dictionary tags and indexes agree.", dict(totals))


if __name__ == "__main__":
    check()
