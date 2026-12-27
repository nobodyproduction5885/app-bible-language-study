// No producer revision is provided in the source-only edition.
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export const REVIEWED_CORPUS = freeze({
  schema: "bibleapp:reviewed-corpus-delivery:v1",
  producer_commit: null,
  archive_sha256: "a94179f2094bd544a27d0c6297b509c700542c6d3a825533591e1422a79d6eff",
  input_identity: "sha256:a772da1a80996e2b7864b4b879c2b5fa9f2a9a6df5bb9ec361a3994c947a85f6",
  directory: "data/word-frequency/v1",
  feature_pack_id: "word-frequency-corpus-v1",
  aggregate_sha256: "sha256:cf5adec3633335cb28ec6274145279dca6bcbe29c85e3a0104a955ef6743b30e",
  bytes: 8443147,
  manifest: {
    file: "manifest.json", bytes: 2528,
    sha256: "sha256:ad5027a2ebf4a6d49012aa7f80f726e9edadfdd9f338b5dcc2607f623649316c",
  },
  source_books: {
    file: "source-books.json", bytes: 12397,
    sha256: "sha256:ff7c4db89e26191f3470e421966bfd4c6f3499627ee0132cb1e7785addce9513",
  },
  editions: [
    {
      id: "bsb", file: "bsb.json", bytes: 1616221, books: 66,
      sha256: "sha256:81dce04d4985e7145fc10fb16931b0ef14a844e38a2f113bd6de667a47991897",
      source_pack_id: "translation-bsb",
      source_revision: "sha256:5a1acdc025e31bf5817befd05f1a5d966ff37a493c38bd5882f85ed5189e4da7",
      counting_profile: "orthographic-english-v2", status: "complete",
      word_occurrences: 726400, counted_word_occurrences: 726400,
      unique_forms: 15580, unavailable_records: 0,
    },
    {
      id: "nestle", file: "nestle.json", bytes: 1073666, books: 27,
      sha256: "sha256:95c6c6a70bdf16d5ae3456d872f83527462da13bc75f65bf7bd7c30a63545217",
      source_pack_id: "source-nestle-1904",
      source_revision: "sha256:b4ecb6308bd9b0e2532b9173dc80c0b709c6812414402347760440efb2f63619",
      counting_profile: "orthographic-greek-v2", status: "complete",
      word_occurrences: 137637, counted_word_occurrences: 137637,
      unique_forms: 19447, unavailable_records: 0,
    },
    {
      id: "wlc", file: "wlc.json", bytes: 5738335, books: 39,
      sha256: "sha256:1cf807f204e360208af0c61d2b8e7acb413b71817b2042fb0d923633e7b0316e",
      source_pack_id: "source-wlc",
      source_revision: "sha256:74ac4d6843cc5a1d52ba7c8028c88b395b36024de1246e3c48a8bce4b945bfcf",
      counting_profile: "orthographic-hebrew-script-v3", status: "partial",
      word_occurrences: null, counted_word_occurrences: 305421,
      unique_forms: 110798, unavailable_records: 3,
    },
  ],
});

export function reviewedCorpusEdition(id) {
  return REVIEWED_CORPUS.editions.find((entry) => entry.id === id) || null;
}
