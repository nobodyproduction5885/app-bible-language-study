// Each slash joins spellings reviewed at this one passage and genealogical position.
// The complete clause sequence must agree. Different accounts and shifted verse
// divisions cannot supply missing names, even when neighboring names look alike.
const slots = [
  ["matthew:1:4","Ram/Aram Amminadab/Aminadab Nahshon/Naasson Salmon"],
  ["matthew:1:7","Solomon Rehoboam/Roboam Abijah/Abia Asa"],
  ["matthew:1:8","Asa Jehoshaphat/Josaphat Joram Uzziah/Ozias"],
  ["matthew:1:9","Uzziah/Ozias Jotham/Joatham Ahaz/Achaz Hezekiah/Ezekias/Ezechias"],
  ["matthew:1:10","Hezekiah/Ezekias/Ezechias Manasseh/Manasses Amon Josiah/Josias"],
  ["matthew:1:13","Zerubbabel/Zorobabel Abiud Eliakim/Eliacim Azor"],
  ["matthew:1:14","Azor Zadok/Sadoc/Sadok Achim Eliud"],
  ["matthew:1:15","Eliud Eleazar/Eliazar Matthan/Mathan Jacob"],
  ["ruth:4:19","Hezron/Esron Ram/Aram Amminadab/Aminadab/Amminidab"],
  ["ruth:4:20","Amminadab/Aminadab/Amminidab Nahshon/Nahasson/Nashon Salmon"],
  ["ruth:4:21","Salmon Boaz/Booz Obed"],["ruth:4:22","Obed Jesse/Isai David"],
  ["luke:3:24","Matthat Levi Melchi Jannai/Janna Joseph"],
  ["luke:3:25","Mattathias/Mathathias Amos Nahum/Naum/Naoum Esli/Hesli Naggai/Nagge"],
  ["luke:3:26","Maath/Mahath Mattathias/Mathathias Semein Josech Joda"],
  ["luke:3:27","Joannen/Joanan/Joannes Rhesa/Resa/Reza Zerubbabel/Zorobabel Shealtiel/Salathiel Neri"],
  ["luke:3:28","Melchi Addi Cosam/Cosan Elmadam/Elmodam/Helmadan Er/Her"],
  ["luke:3:29","Joshua Eliezer Jorim Matthat Levi"],
  ["luke:3:30","Simeon/Symeon Judah/Juda/Judas Joseph Jonam/Jonan/Jona Eliakim"],
  ["luke:3:31","Melea/Meleas Menna/Menan Mattatha/Mathatha Nathan David"],
  ["luke:3:32","Jesse Obed Boaz/Booz Sala Nahshon/Naasson"],
  ["luke:3:33","Amminadab Admin Arni Hezron Perez Judah"],
  ["luke:3:34","Jacob Isaac Abraham Terah/Thara/Thare Nahor/Nachor"],
  ["luke:3:35","Serug Reu Peleg Eber Shelah"],
  ["luke:3:36","Cainan Arphaxad Shem/Sem Noah/Noe Lamech"],
  ["luke:3:37","Methuselah/Mathusala/Methusala/Mathusale Enoch/Henoch Jared Mahalalel/Mahalaleel/Maleleel/Malaleel Cainan"]
];
function namesInChain(ref,text) {
  const clauses = text.trim().replace(/[.,;]$/u,"").split(/\s*[,.;]\s*/u);
  const names = [];
  if (ref.startsWith("luke:")) {
    for (const clause of clauses) {
      const match = /^(?:(?:[Ww]hich|[Ww]ho) was )?(?:(?:the[ '’])?son )?[Oo]f ([A-Z][a-z-]*)$/u.exec(clause);
      if (!match) return [];
      names.push(match[1]);
    }
  } else {
    for (const clause of clauses) {
      const match = /^(?:[Aa]nd )?([A-Z][a-z-]*) (?:was the father of|the father of|became the father of|begat|begot) ([A-Z][a-z-]*)$/u.exec(clause);
      if (!match || (names.length && names.at(-1) !== match[1])) return [];
      if (!names.length) names.push(match[1]);
      names.push(match[2]);
    }
  }
  return names;
}

export function reviewGenealogyWordings({entries,editions,verse,attest}) {
  const lookup = new Map();
  for (const p of entries.values()) for (const m of p.mentions) {
    if (!(m.editions & 1)) continue;
    const key = m.ref+"\t"+m.word;
    lookup.set(key,lookup.has(key) && lookup.get(key) !== p ? null : p);
  }
  const decisions = [];
  for (const [ref,sequence] of slots) {
    const readings = sequence.split(" ").map(slot=>slot.split("/"));
    for (const edition of editions) {
      const words = namesInChain(ref,verse(ref,edition));
      const agrees = readings.length === words.length && readings.every((slot,i)=>slot.includes(words[i]));
      if (!agrees && edition === "bsb") throw Error("Primary genealogy wording changed at "+ref);
      let qualified = 0;
      if (agrees) for (const [i,slot] of readings.entries()) {
        const person = lookup.get(ref+"\t"+slot[0]);
        if (!person) continue;
        attest(person,ref,words[i],edition);
        qualified++;
      }
      decisions.push({ref,edition,qualified,disposition:agrees ? "reviewed_account_sequence" : "different_or_unresolved_sequence"});
    }
  }
  return decisions;
}
