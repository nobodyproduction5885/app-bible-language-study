# Bible Language Study · Berean Standard Bible and King James Version

## Prepare a local reader

The repository contains the reader, conversion tools and fictional tests. The two Bible texts, dictionaries, concordances and search indexes stay on your computer. For the sample without downloads, run `npm run serve` in a regular checkout.

For the full edition, start in a checkout containing this change. Use Git, Python 3.10+ and Node 24.18 or later in the 24.x line. Create a separate copy outside any synchronized or version-controlled directory. The commands below use a new sibling directory named `study`. Removing the remote affects only that new copy.

```powershell
mkdir ../study
git clone --no-local . ../study/reader
git -C ../study/reader remote remove origin
mkdir ../study/sources
cd ../study/reader
```

From the new reader, save the five [source downloads](#sources) under their listed filenames in `../sources`. Keep the KJV archive zipped. Run `node scripts/build-berean.mjs` from the new reader. It creates `../Berean` and refuses to overwrite an existing edition. See [verification and build commands](#rebuild-or-verify) for subsequent checks and the Windows build.

## Start reading

**After building the Windows app**, open its output folder and double-click **Bible Language Study.exe**. Keep its data folder beside it. This portable build uses the installed Microsoft Edge WebView2 runtime. It does not need a server, Node or an internet connection to read or search. The window title is Bible App Reader.

**In a browser**, run `node scripts/serve-berean.mjs` from the separate reader and open [the local reader](http://127.0.0.1:47232/). The server verifies the edition inventory before it starts. Use `--port 0` to select a free port and open the address it prints. Browser notes belong to that address, so return to the same port to use them again. Leave the terminal open while reading and use Ctrl+C to stop the server.

1. Use **Book** and **Chapter** to open a passage.
2. Select a circled verse number. With BSB selected, **Language Study** shows the original words in source order, the BSB wording, transliteration, grammar and Strong’s numbers where supplied. Scroll inside the panel to read the next word.
3. Try Psalm 23:1 for Hebrew, Daniel 2:4 for the transition to Aramaic and John 1:1 for Greek.
4. Choose **Search**, enter `beginning word` and select **John 1:1**. The search matches verses containing all the remaining terms after skipping common words and one-letter terms. Change **Scope** to search only the current book.
5. Use **Interpretation** on a word card for your own meaning. Use **My Data** to export a backup before switching devices or changing editions.

The Windows app and browser profile have separate saved data. The fictional Garden preview and its tab-only practice notes are separate from the installed Bible and private write-ups. There is no automatic synchronization. Keep backups separate. Word numbering can differ between editions.

## Compare the two translations

**Compare** starts on. Each row shows the same verse in the Berean Standard Bible (BSB) and the King James Version (KJV). On narrow screens the labeled passages stack under each verse number. Turn Compare off to read just the first translation. This preference survives a restart on the same device and profile.

- Use **Translation** to set the first column for search, verse cards and text selections. Word Study works in either column.
- In **Following** mode, hover or focus a word for a preview. Select it to lock the word and open the dictionary. The selected phrase appears in teal and the matching wording in yellow. **Close** keeps the selection. Select another word to change it. **Clear**, Escape or clicking the reader background resumes Following.
- In John 3:16, select KJV **only begotten** to find BSB **one and only**. Both carry G3439. The comparison uses the same verse and exact number. When each side repeats it equally, the highlighted occurrence follows reading order and the other possible matches are underlined. Word order may differ. If counts differ, all possible matches are highlighted. Wording without a shared tag stays unpaired.
- Use **Cite in a note** in the dictionary or locked panel to start a private write-up. The app checks the selected wording against its edition, inserts the phrase, reference and Strong’s number, and attaches the verse with the correct translation. The draft is kept locally. Choose **Save write-up** to save it.
- Select a linked word in either column. The results open for the version you clicked. In the dictionary, choose **BSB** or **KJV** to compare uses of that exact number. Opening a result keeps both columns in their current order and highlights the matches in the selected version.
- Try “was” in John 1:1. The BSB links it to G1510. The KJV tags it G2258. To compare how the same English phrase is tagged, select the phrase on each side. The results buttons keep the current number fixed.
- The KJV cards use the English order and show dictionary headwords. The KJV file does not identify an inflected form or grammatical analysis for each tag. KJV words without a tag stay plain. BSB cards still show the parsed original words.

## Read the word summary

Hover or focus a linked phrase to see its **Word Study** panel. Click for the dictionary, then choose **Close** to keep the summary beside the passage. The selected phrase, dictionary headword and transliteration appear above the definition. **Lexical summary** distinguishes the headword from its form in the verse. It includes grammar, origin, phonetic spelling and KJV renderings where supplied.

- Try **Jesus** in 2 Timothy 2:1. The dictionary headword is Ἰησοῦς. The BSB form in this verse is Ἰησοῦ, tagged N-DMS. Select H3091 to inspect the linked Hebrew entry.
- Try **In the beginning** in Genesis 1:1. The Hebrew headword H7225 has a phonetic spelling and links to H7218. The Hebrew and Aramaic dictionary includes phonetic spellings. The Greek dictionary supplies transliterations only.
- With the KJV selected, any matching grammatical forms come from the BSB for that verse. The summary identifies the source and can show multiple forms. If the editions have no shared tag, the app leaves that comparison empty.
- The use counts open the corresponding translation’s concordance. Previous and Next open the nearest available dictionary numbers, skipping gaps. The letter tiles and marks describe the dictionary headword. Read Hebrew and Aramaic tiles from right to left.
- Closing a related entry keeps the original reader selection. **Cite in a note** always carries the selected wording and edition into a new private write-up.

## Look up a word

Select **shepherd** in Psalm 23:1 or **Word** in John 1:1. You can also open a verse number and choose the Hebrew, Aramaic or Greek word, its English wording, or **Definition & uses**. The **Strong’s** button beside the chapter opens the most recent results. Enter a number such as `H7462` or `G3056` to look it up directly.

- **Verse comparison** shows the selected verse in both translations. The same highlights stay in the reader after you close the window.
- **Definition** and **Word origin** preserve the dictionary text. Select a linked number to explore it, then use **Back**.
- **Grammar and form** shows the BSB parsing for the selected source word. For a KJV selection it shows any matching BSB forms in that verse, labeled by source. Direct number searches use the first available BSB verse as an example.
- **Translation examples** samples up to three distinct phrases per translation from the first 40 tagged verses. **KJV renderings** lists the dictionary’s traditional English equivalents.
- Use the book filter and **Next** or **Previous** to explore every occurrence in Bible order. A repeated word counts once per use and its verse appears once. Selecting a reference opens the passage. Choose **Strong’s** again to resume the list.
- The BSB concordance groups forms by the exact Strong’s number in the Berean translation tables. It includes uses with no separate English wording. The source form appears alongside each result. Highlighting identifies the associated BSB phrase, which can cover several words. It cannot establish a separate meaning for every English word in that phrase.
- The BSB reader leaves bracketed additions, missing correspondences and unnumbered forms unlinked. Use the circled verse number to review the full source-word sequence. The 6,038 forms without a number remain on their cards. Two plain-text additions in Exodus 38:28 and Judges 16:14 have no matching table wording.
- Counts can differ from other concordances because these results follow this edition’s source and numbering. For example, G3056 has 331 uses across 318 BSB verses and 339 uses across 313 KJV verses. Both count three uses in John 1:1.

## What is included

| Content | Count |
| --- | ---: |
| Books | 66 |
| Chapters | 1,189 |
| Verse numbers | 31,102 |
| BSB verses containing English text | 31,086 |
| KJV verses containing English text | 31,102 |
| KJV word tags | 349,308 |
| Distinct KJV Strong’s numbers | 14,057 |
| Indexed KJV word occurrences | 793,342 |
| BSB verses with source words | 31,085 |
| Hebrew forms | 300,668 |
| Aramaic forms | 4,826 |
| Greek forms | 138,131 |
| BSB word cards | 443,625 |
| BSB cards with Strong’s numbers | 437,587 |
| Hebrew and Aramaic dictionary entries | 8,674 |
| Greek dictionary entries | 5,523 |
| Distinct BSB Strong’s numbers | 13,876 |
| BSB English links | 379,143 |
| Indexed BSB word occurrences | 730,430 |

The BSB publisher leaves 16 numbered verse fields empty. The KJV includes the text at all 16 references. The reader labels these in place, so the next verse keeps its number. Nehemiah 7:68 has English text and no source words in the table. The exact list is in `data/source-manifest.json`.

The BSB cards preserve the source word, transliteration, language and parsing from the translation tables. One English phrase can cover multiple original words. Brackets follow the table. Text on a word card is the translator’s wording for that passage. Manuscript comparisons, footnotes and commentary are outside this edition.

## Sources

The [King James (Authorized) Version with Strong’s numbers](https://ebible.org/details.php?id=eng-kjv2006) comes courtesy of CrossWire Bible Society and eBible.org. Consult the original publisher’s notices and the archive’s copr.htm for details, including UK printing restrictions. The converter uses the 66-book USFX text, retains each numbered verse, places the 116 Psalm titles at the start of verse 1, normalizes spacing and leaves out footnotes, paragraph symbols and unnumbered section labels. Each KJV link comes directly from the corresponding USFX word tag.

The Berean Bible text and translation tables come from the [Berean Bible downloads](https://berean.bible/downloads.htm). See the [publisher’s terms](https://berean.bible/terms.htm) and the two original notices in the data source manifest. The original project’s NOTICE.md describes a separate OpenBible edition. This build uses the two Berean files directly.

The Hebrew and Greek dictionaries come from [Open Scriptures](https://github.com/openscriptures/strongs/tree/0acd2f251c2d35ff8db2dece4e0593979d3ac223), based on James Strong’s 1894 Hebrew and 1890 Greek dictionaries. Open Scriptures credits David Instone-Brewer and David Troidl for the Hebrew work and Ulrik Petersen for Greek XML. JSON © 2010 and 2009 Open Scriptures, respectively. The repackaged dictionary data retains the [CC BY-SA](https://creativecommons.org/licenses/by-sa/) notice. See the exact source headers in `data/source-manifest.json`. The importer parses the JSON as data, organizes the entries by number and adds verse lists computed from the Berean tables. The full definition preserves the derivation because some entries place part or all of the explanation there.

| Download | SHA-256 |
| --- | --- |
| [eng-kjv2006_usfx.zip](https://ebible.org/Scriptures/eng-kjv2006_usfx.zip) | `a2080392f1dff253fe156f27fac9b0feea9254ab8e77314d13bb5cd22a8b6b53` |
| [bsb.txt](https://bereanbible.com/bsb.txt) | `2ac3af1de52d4e68261cba91d85c320b7eadc6560e830d99e591767b8ff5ca96` |
| [bsb_tables.tsv](https://bereanbible.com/bsb_tables.tsv) | `aa2a9a0f004d015738cd1839c7c56c3be2549e0d4f4537090c2017268c223c60` |
| [strongs-hebrew-dictionary.js](https://raw.githubusercontent.com/openscriptures/strongs/0acd2f251c2d35ff8db2dece4e0593979d3ac223/hebrew/strongs-hebrew-dictionary.js) | `5ce6aeed551c709f49bcfa341cadf2f34bc7599b85d9de9e6ac2ecbf60fc3739` |
| [strongs-greek-dictionary.js](https://raw.githubusercontent.com/openscriptures/strongs/0acd2f251c2d35ff8db2dece4e0593979d3ac223/greek/strongs-greek-dictionary.js) | `7624ee738ae47e80f1a352223e28a26d011c9cd4898822cee52f47a010c04efd` |

## Rebuild or verify

To test the paired reader without a Bible dataset, install Microsoft Edge, run `npm ci --ignore-scripts`, then run `node tests/paired-preview-browser.mjs`. This uses a temporary browser profile with invented Garden text, tags and definitions held in memory. The next steps are for the full local edition.

Keep the application source in a remote-free copy named `reader` beside the `sources` and `Berean` folders. All five downloaded files go in `sources`. Never put generated data inside the code checkout. Run the following from `reader` with Python 3.10 or newer and Node 24.18 or later in the 24.x line. Set the PYTHON environment variable if the interpreter is outside PATH.

```powershell
# For a fresh setup with no Berean folder
node scripts/build-berean.mjs

# On an existing installation, compare all files without changing them
node scripts/build-berean.mjs --check

# Produce a separate copy for comparison
node scripts/build-berean.mjs --name NextEdition

# Serve the Berean edition on the local computer
node scripts/serve-berean.mjs
```

The converter checks all five source hashes before publishing the finished directory. It reads each BSB verse directly from the plain text, groups the table by VerseId and sorts the forms numerically by Hebrew or Greek order within each verse. It retains unnumbered source words. It removes paragraph markup and placeholder punctuation from card wording only. The BSB English verse fields remain unchanged.

The independent comparison uses Python 3. The browser test uses a fresh Edge profile and the project's Playwright dependency. The tests for the older OpenBible edition require different data.

```powershell
python -I -X utf8 tests/berean-source.py
python -I -X utf8 tests/kjv-source.py
npm ci --ignore-scripts
npm run test:source
node tests/berean-browser.mjs --all-chapters
node tests/strongs-berean-browser.mjs
node tests/kjv-browser.mjs
node tests/paired-word-study-browser.mjs --all-links
```

For the Windows build, use PowerShell 7 with Node, npm, Git, Rust, MSVC build tools and the Windows SDK available. The script verifies the data, builds the Tauri reader and checks the packaged files against the inventory. Use a fresh destination name each time. The app identifier is `com.nobodyworld.bibleappreader.berean`. The portable app is an unsigned local build.

```powershell
./scripts/build-berean-windows.ps1 -Name WindowsNext
```
