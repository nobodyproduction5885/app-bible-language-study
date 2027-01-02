"""Extract the reviewed eBible.org KJV USFX archive as text and explicit word ranges."""
from hashlib import sha256
from pathlib import Path
import json
import re
import sys
from xml.parsers import expat
from zipfile import ZipFile

REVISION = "a2080392f1dff253fe156f27fac9b0feea9254ab8e77314d13bb5cd22a8b6b53"
BOOKS = ("GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC "
         "SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK "
         "JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN "
         "2JN 3JN JUD REV").split()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


class Reader:
    def __init__(self):
        self.books = []
        self.ch = self.v = None
        self.active = self.skip = self.title = False
        self.code = None
        self.clear()

    def clear(self):
        self.text = ""
        self.space = False
        self.links = []
        self.title_end = 0

    def start(self, tag, attr):
        if tag == "book":
            self.book = attr["id"]
            require(self.book == BOOKS[len(self.books)], "Wrong book order")
            self.record = {"chapters": {}, "word_links": {}, "titles": {}}
            self.books.append(self.record)
        elif tag == "c":
            self.ch = attr["id"]
            require(not self.text and self.ch not in self.record["chapters"], "Duplicate chapter")
            self.record["chapters"][self.ch] = {}
            self.record["word_links"][self.ch] = {}
        elif tag == "d":
            require(self.book == "PSA" and not self.active and not self.text, "Unexpected heading")
            self.active = self.title = True
        elif tag == "v":
            self.v = attr["id"]
            require(not self.active and attr["bcv"] == ".".join((self.book, self.ch, self.v)), attr["bcv"])
            require(self.v not in self.record["chapters"][self.ch], "Duplicate verse")
            require(not self.title_end or self.v == "1", "Unexpected superscription")
            self.active = True
        elif tag == "ve":
            require(self.active and self.text and not self.skip and not self.code, "Malformed verse")
            self.record["chapters"][self.ch][self.v] = self.text
            self.record["word_links"][self.ch][self.v] = self.links
            if self.title_end:
                self.record["titles"][self.ch] = self.title_end
            self.active = False
            self.clear()
        elif tag == "f":
            self.skip = True
        elif tag == "w":
            require(self.active and not self.skip and self.code is None, "Orphan word")
            raw = attr["s"]
            require(re.fullmatch(r"[GH]\d{4}", raw), "Unexpected Strong's tag "+raw)
            self.code = raw[0]+str(int(raw[1:]))
            self.word_start = None

    def characters(self, value):
        if not self.active or self.skip:
            return
        # The pinned edition uses BMP characters only, so offsets are also UTF-16 offsets.
        require(all(ord(c) <= 65535 for c in value), "Review Unicode character offsets")
        for chunk in re.findall(r"\s+|\S+", value.replace("¶", " ")):
            if chunk.isspace():
                self.space = True
                continue
            if self.space and self.text:
                self.text += " "
            self.space = False
            if self.code and self.word_start is None:
                self.word_start = len(self.text)
            self.text += chunk

    def end(self, tag):
        if tag == "w":
            require(self.code and self.word_start is not None, "Empty tag")
            self.links.append([self.word_start, len(self.text), self.code, len(self.links)+1])
            self.code = None
        elif tag == "f":
            self.skip = False
        elif tag == "d":
            self.title_end = len(self.text)
            self.space = True
            self.active = self.title = False


def parse(path):
    require(sha256(path.read_bytes()).hexdigest() == REVISION, "Unreviewed KJV archive")
    reader = Reader()
    parser = expat.ParserCreate()
    parser.StartElementHandler = reader.start
    parser.CharacterDataHandler = reader.characters
    parser.EndElementHandler = reader.end
    with ZipFile(path) as archive:
        parser.Parse(archive.read("eng-kjv2006_usfx.xml"), True)
    require(len(reader.books) == 66 and not reader.active and not reader.text, "Incomplete KJV")
    return reader.books


if __name__ == "__main__":
    result = parse(Path(sys.argv[1]))
    sys.stdout.buffer.write(json.dumps(result, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
