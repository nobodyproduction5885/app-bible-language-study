// Additional book-by-book editorial review, applied only after the qualified pilot.
// A passage-local label is kept when biography or cross-book identity is uncertain.
export const people = [];
export const assertions = [];
export const aliases = [];
export const relationships = [];
export const extraMentions = [];
function person(key,label,description,source,ref,word=label,kind="named") {
  people.push([key,label,description,source,kind,[ref+"|"+word]]);
}
function more(id,ref,word) {extraMentions.push([id,ref,word]);}
function attribute(id,kind,facet,value,text,refs) {assertions.push([id,kind,facet,value,text,refs]);}
function relation(a,type,b,ref,account,basis="stated",note) {relationships.push([a,type,b,ref,account,basis,note]);}

person("enosh","Enosh","In Seth’s genealogy","Enosh_1","genesis:5:6");
relation("seth","ancestor","enosh","genesis:5:6","Genesis","genealogy");
person("keturah","Keturah","Wife of Abraham in Genesis 25","Keturah_1","genesis:25:1");
relation("abraham","spouse","keturah","genesis:25:1","Genesis");
for(const name of ["Zimran","Jokshan","Medan","Midian","Ishbak","Shuah"]) {
  const key=name.toLowerCase()+"-keturah";
  person(key,name,"Named among Keturah’s sons",name+"_1","genesis:25:2");
  for(const p of ["keturah","abraham"]) relation(p,"parent",key,"genesis:25:1 genesis:25:2","Genesis","birth");
}
person("bilhah","Bilhah","Rachel’s maidservant","Bilhah_1","genesis:35:25");
person("zilpah","Zilpah","Leah’s maidservant","Zilpah_1","genesis:35:26");
for(const [name,mother,number] of [["Simeon","leah",23],["Levi","leah",23],["Issachar","leah",23],["Zebulun","leah",23],
  ["Benjamin","rachel",24],["Dan","bilhah",25],["Naphtali","bilhah",25],["Gad","zilpah",26],["Asher","zilpah",26]]) {
  const ref="genesis:35:"+number, key=name.toLowerCase()+"-jacob";
  person(key,name,"Son of "+mother[0].toUpperCase()+mother.slice(1)+" in Genesis 35",name+"_1",ref);
  relation(mother,"parent",key,ref,"Genesis");relation("jacob","parent",key,"genesis:35:22 "+ref,"Genesis");
}
for(const name of ["Manasseh","Ephraim"]) {
  const key=name.toLowerCase()+"-joseph";person(key,name,"Joseph’s son in Egypt",name+"_1","genesis:48:1");
  relation("joseph-rachel","parent",key,"genesis:48:1","Genesis");
  relation("jacob","household",key,"genesis:48:1 genesis:48:5","Genesis","reported","Jacob declares that Joseph’s two sons will be reckoned as his.");
}
for(const name of ["Nadab","Abihu","Ithamar"]) {
  const key=name.toLowerCase()+"-aaron";person(key,name,"Son of Aaron and Elisheba",name+"_1","exodus:6:23");
  relation("aaron","parent",key,"exodus:6:23","Exodus","birth");more(key,"1_chronicles:6:3",name);
}
more("aaron","leviticus:10:1","Aaron");more("moses","leviticus:10:6","Moses");
person("joshua-nun","Joshua","Son of Nun","Joshua_1","deuteronomy:34:9");
person("rahab","Rahab","Woman who received the spies in Jericho","Rahab_1","joshua:2:1");more("rahab","hebrews:11:31","Rahab");
person("deborah-judge","Deborah","Prophetess and judge","Deborah_2","judges:4:4");
attribute("deborah-judge","narrator","role","Judge","Judges describes Deborah judging Israel at that time.","judges:4:4");
person("samuel-hannah","Samuel","The boy who answered the call","Samuel_2","1_samuel:3:10");
person("elijah","Elijah","The Tishbite who spoke to Ahab","Elijah_1","1_kings:17:1");more("elijah","james:5:17","Elijah");
person("naaman-aram","Naaman","Commander of the Aramean army","Naaman_2","2_kings:5:1");
attribute("naaman-aram","narrator","role","Commander","Kings introduces Naaman as the commander of the king of Aram’s army.","2_kings:5:1");
person("jabez","Jabez","The man who asked for blessing","Jabez_1","1_chronicles:4:9");
attribute("jabez","action","event","Petition","Jabez asks for blessing, protection and an enlarged territory.","1_chronicles:4:10");
person("josiah-king","Josiah","King who began to reign at eight","Josiah_1","2_chronicles:34:1");
attribute("josiah-king","narrator","chronology","Reign in Jerusalem","Chronicles gives his accession age as eight and his reign as thirty-one years.","2_chronicles:34:1");
person("ezra-scribe","Ezra","Scribe skilled in the Law of Moses","Ezra_1","ezra:7:6");
person("nehemiah-hacaliah","Nehemiah","Son of Hacaliah in Susa",null,"nehemiah:1:1");
attribute("nehemiah-hacaliah","self","role","Cupbearer","The first-person account identifies his office as cupbearer to the king.","nehemiah:1:11");
person("esther","Esther","Hadassah, brought up by Mordecai","Hadassah_1","esther:2:7");
aliases.push(["esther","Hadassah","esther:2:7"]);
person("mordecai-esther","Mordecai","The relative who raised Esther","Mordecai_2","esther:2:7");
relation("mordecai-esther","parent","esther","esther:2:7","Esther","adoptive","Mordecai took his uncle’s daughter as his own daughter after her parents died.");
person("job-uz","Job","Man in the land of Uz","Job_1","job:1:1");
attribute("job-uz","narrator","reputation","Introduction in Uz","The opening narrator describes Job as upright and as shunning evil.","job:1:1");
more("david","psalms:78:70","David");person("lemuel","Lemuel","King addressed by his mother","Lemuel_1","proverbs:31:1");
person("lemuel-mother","Lemuel’s mother","Teacher named by her relationship to the king",null,"proverbs:31:1","his mother","unnamed");
relation("lemuel-mother","parent","lemuel","proverbs:31:1","Proverbs");
person("teacher-ecclesiastes","The Teacher","Voice introduced in Ecclesiastes",null,"ecclesiastes:1:1","the Teacher","unnamed");
more("solomon","songs:3:7","Solomon");
person("isaiah-amoz","Isaiah","Son of Amoz","Isaiah_1","isaiah:1:1");
person("jeremiah-hilkiah","Jeremiah","Son of Hilkiah from Anathoth","Jeremiah_6","jeremiah:1:1");
person("lamentations-speaker","Speaker in Lamentations 3","First-person voice of the afflicted man",null,"lamentations:3:1","the man","unnamed");
person("ezekiel-buzi","Ezekiel","Priest and son of Buzi","Ezekiel_1","ezekiel:1:3");
person("daniel-belteshazzar","Daniel","Called Belteshazzar in Babylon","Daniel_2","daniel:1:7");
aliases.push(["daniel-belteshazzar","Belteshazzar","daniel:1:7"]);
person("hosea","Hosea","Husband of Gomer","Hosea_1","hosea:1:3");
person("gomer-diblaim","Gomer","Daughter of Diblaim","Gomer_2","hosea:1:3");
relation("hosea","spouse","gomer-diblaim","hosea:1:3","Hosea");
for(const [book,who,desc,source] of [
  ["joel","Joel","Son of Pethuel","Joel_11"],["amos","Amos","Sheepherder from Tekoa","Amos_1"],
  ["obadiah","Obadiah","Named in the vision concerning Edom","Obadiah_12"],["jonah","Jonah","Son of Amittai","Jonah_1"],
  ["micah","Micah","The Moreshite","Micah_4"],["nahum","Nahum","The Elkoshite","Nahum_1"],
  ["habakkuk","Habakkuk","Prophet who received a vision","Habakkuk_1"],["zephaniah","Zephaniah","Son of Cushi","Zephaniah_3"],
  ["haggai","Haggai","Prophet during the reign of Darius","Haggai_1"],["zechariah","Zechariah","Prophet and son of Berechiah",null],
  ["malachi","Malachi","Named in the book’s opening address",null]]) {
  person(book+"-opening",who,desc,source,book+":1:1");
}
attribute("amos-opening","narrator","role","Sheepherder","The opening describes Amos among the sheepherders of Tekoa.","amos:1:1");
person("simon-cyrene","Simon","Man from Cyrene compelled to carry the cross","Simon_5","mark:15:21","Simon of Cyrene");
person("widow-offering","Widow at the treasury","Woman who put in two small coins",null,"luke:21:2","a poor widow","unnamed");
person("lydia","Lydia","From Thyatira, a dealer in purple cloth","Lydia_1","acts:16:14");
attribute("lydia","narrator","role","Dealer in purple cloth","Acts identifies her trade and names her city as Thyatira.","acts:16:14");
person("aquila","Aquila","Priscilla’s husband, a native of Pontus","Aquila_1","acts:18:2");
person("priscilla","Priscilla","Aquila’s wife","Priscilla_1","acts:18:2");more("priscilla","romans:16:3","Prisca");aliases.push(["priscilla","Prisca","romans:16:3"]);
relation("aquila","spouse","priscilla","acts:18:2","Acts");more("aquila","romans:16:3","Aquila");
person("phoebe","Phoebe","Commended in Romans","Phoebe_1","romans:16:1");
attribute("phoebe","attributed","affiliation","Cenchrea","The letter commends Phoebe as a servant of the church in Cenchrea.","romans:16:1");
more("paul","1_corinthians:1:12","Paul");more("paul","2_corinthians:1:1","Paul");more("peter","galatians:2:9","Cephas");
person("tychicus","Tychicus","Messenger described in Ephesians","Tychicus_1","ephesians:6:21");
person("epaphroditus","Epaphroditus","Messenger and fellow worker in Philippians","Epaphroditus_1","philippians:2:25");
person("luke-physician","Luke","Physician in the Colossian greeting","Luke_1","colossians:4:14");
attribute("luke-physician","attributed","role","Physician","The closing greeting calls Luke the beloved physician.","colossians:4:14");
person("timothy","Timothy","Named with Paul in the letter greetings","Timothy_1","2_corinthians:1:1");
for(const r of ["1_thessalonians:1:1","2_thessalonians:1:1","1_timothy:1:2"])more("timothy",r,"Timothy");
person("lois","Lois","Timothy’s grandmother","Lois_1","2_timothy:1:5");
person("eunice","Eunice","Timothy’s mother","Eunice_1","2_timothy:1:5");
relation("lois","ancestor","timothy","2_timothy:1:5","2 Timothy","stated","The letter calls Lois his grandmother.");
relation("eunice","parent","timothy","2_timothy:1:5","2 Timothy");
person("titus","Titus","Recipient of the letter to Titus","Titus_1","titus:1:4");
person("onesimus","Onesimus","Subject of the appeal in Philemon","Onesimus_1","philemon:1:10");
more("peter","1_peter:1:1","Peter");more("peter","2_peter:1:1","Simon Peter");
more("jesus","1_john:1:3","Jesus Christ");more("jesus","2_john:1:3","Jesus Christ");
person("gaius-third-john","Gaius","Addressee of Third John",null,"3_john:1:1");
person("enoch-jude","Enoch","Called seventh from Adam in Jude","Enoch_2","jude:1:14");
more("adam","jude:1:14","Adam");
person("john-patmos","John","Speaker on Patmos in Revelation",null,"revelation:1:9");
attribute("john-patmos","self","place","Patmos","The speaker identifies himself as John and places himself on Patmos.","revelation:1:9");

export const boundaries=[
  ["divine","genesis:1:1","God","Divine referent. The BibleData source convention does not link this wording to the Jesus profile."],
  ["collective","exodus:1:7","Israelites","Collective people, separate from Jacob’s personal identity."],
  ["parable","luke:10:30","A man","Story character in the Good Samaritan account."],
  ["parable","luke:15:11","a man","Father in the story about two sons."],
  ["parable","luke:16:20","Lazarus","Beggar in the rich man narrative. No identification with Lazarus of Bethany."],
  ["symbolic","revelation:12:1","a woman","Woman in the sign described by the vision. Interpretive identifications remain open."],
  ["ambiguous","2_john:1:1","the chosen lady","Individual and collective readings remain possible."],
  ["ambiguous","ecclesiastes:1:1","the Teacher","Passage-scoped voice. No identity merge with Solomon."],
  ["ambiguous","lamentations:3:1","the man","Literary speaker. Historical identity remains unknown."],
  ["ambiguous","revelation:1:9","John","Voice on Patmos. No automatic merge with John son of Zebedee."],
  ["ambiguous","3_john:1:1","Gaius","No cross-book identification established by the personal name."],
  ["attributed_kinship","philemon:1:10","my child","Epistolary description. No biological relationship assigned."]
];

/* Textual names by verse in the two Gospel genealogies. Stable BibleData keys are
   explicitly paired only within this reviewed account. Variant identifications
   and shifted verse boundaries remain separate where the linkage is uncertain. */
export const genealogyVerses = {
  "matthew:1:2":"Abraham=Abram_1 Isaac=Isaac_1 Jacob=Jacob_1 Judah=Judah_1",
  "matthew:1:3":"Judah=Judah_1 Perez=Perez_1 Zerah=Zerah_3 Tamar=Tamar_1 Hezron=Hezron_2 Ram=Ram_1",
  "matthew:1:4":"Ram=Ram_1 Amminadab=Amminadab_1 Nahshon=Nahshon_1 Salmon=Salmon_1",
  "matthew:1:5":"Salmon=Salmon_1 Boaz=Boaz_1 Rahab=Rahab_1 Obed=Obed_1 Ruth=Ruth_1 Jesse=Jesse_1",
  "matthew:1:6":"Jesse=Jesse_1 David=David_1 Solomon=Solomon_1 Uriah=Uriah_1",
  "matthew:1:7":"Solomon=Solomon_1 Rehoboam=Rehoboam_1 Abijah=Abijam_1 Asa=Asa_1",
  "matthew:1:8":"Asa=Asa_1 Jehoshaphat=Jehoshaphat_3 Joram=Jehoram_1 Uzziah=Azariah_3",
  "matthew:1:9":"Uzziah=Azariah_3 Jotham=Jotham_2 Ahaz=Ahaz_1 Hezekiah=Hezekiah_1",
  "matthew:1:10":"Hezekiah=Hezekiah_1 Manasseh=Manasseh_3 Amon=Amon_2 Josiah=Josiah_1",
  "matthew:1:11":"Josiah=Josiah_1 Jeconiah=Jehoiachin_1",
  "matthew:1:12":"Jeconiah=Jehoiachin_1 Shealtiel=Shealtiel_1 Zerubbabel=Zerubbabel_2",
  "matthew:1:13":"Zerubbabel=Zerubbabel_2 Abiud=Abihud_2 Eliakim=Eliakim_4 Azor=Azor_1",
  "matthew:1:14":"Azor=Azor_1 Zadok=Zadok_7 Achim=Achim_1 Eliud=Eliud_1",
  "matthew:1:15":"Eliud=Eliud_1 Eleazar=Eleazar_9 Matthan=Matthan_1 Jacob=Jacob_2",
  "matthew:1:16":"Jacob=Jacob_2 Joseph=Joseph_6 Mary=Mary_1",
  "luke:3:23":"Joseph=Joseph_6 Heli=Eli_2",
  "luke:3:24":"Matthat=Matthat_1 Levi=Levi_2 Melchi=Melchi_1 Jannai=Jannai_1 Joseph=Joseph_9",
  "luke:3:25":"Mattathias=Mattathias_1 Amos=Amos_2 Nahum=Nahum_2 Esli=Hesli_1 Naggai=Naggai_1",
  "luke:3:26":"Maath=Maath_1 Mattathias=Mattathias_2 Semein=Semein_1 Josech=Josech_1 Joda=Joda_1",
  "luke:3:27":"Joannen=Joanan_1 Rhesa=Rhesa_1 Zerubbabel=Zerubbabel_3 Shealtiel=Shealtiel_3 Neri=Neri_1",
  "luke:3:28":"Melchi=Melchi_2 Addi=Addi_1 Cosam=Cosam_1 Elmadam=Elmadam_1 Er=Er_3",
  "luke:3:29":"Joshua=Joshua_5 Eliezer=Eliezer_9 Jorim=Jorim_1 Matthat=Matthat_2 Levi=Levi_3",
  "luke:3:30":"Simeon=Simeon_3 Judah=Judah_5 Joseph=Joseph_10 Jonam=Jonam_1 Eliakim=Eliakim_5",
  "luke:3:31":"Melea=Melea_1 Menna=Menna_1 Mattatha=Mattatha_1 Nathan=Nathan_1 David=David_1",
  "luke:3:32":"Jesse=Jesse_1 Obed=Obed_1 Boaz=Boaz_1 Nahshon=Nahshon_1",
  "luke:3:33":"Amminadab=Amminadab_1 Admin=Admin_1 Hezron=Hezron_2 Perez=Perez_1 Judah=Judah_1",
  "luke:3:34":"Jacob=Jacob_1 Isaac=Isaac_1 Abraham=Abram_1 Terah=Terah_1 Nahor=Nahor_1",
  "luke:3:35":"Serug=Serug_1 Reu=Reu_1 Peleg=Peleg_1 Eber=Eber_1 Shelah=Shelah_1@36",
  "luke:3:36":"Cainan=Cainan_1 Arphaxad=Arpachshad_1 Shem=Shem_1 Noah=Noah_1 Lamech=Lamech_2@37",
  "luke:3:37":"Methuselah=Methuselah_1 Enoch=Enoch_2 Jared=Jared_1 Mahalalel=Mahalalel_1 Cainan=Kenan_1@38",
  "luke:3:38":"Enosh=Enosh_1 Seth=Seth_1 Adam=Adam_1"
};
// These BSB slots do not acquire a disputed cross-edition identity solely from
// position. They have a stable passage-scoped entry with its own actual wording.
export const distinctSlots=[
  ["sala-luke","Sala","luke:3:32"],["arni-luke","Arni","luke:3:33"]
];

person("andrew-peter","Andrew","Brother of Simon Peter","Andrew_1","matthew:4:18");
relation("peter","sibling","andrew-peter","matthew:4:18","Matthew");
person("caleb-jephunneh","Caleb","Son of Jephunneh, of the tribe of Judah","Caleb_1","numbers:13:6");
attribute("caleb-jephunneh","narrator","tribe","Judah","Numbers lists Caleb as the representative from Judah.","numbers:13:6");
more("joshua-nun","numbers:13:8","Hoshea");aliases.push(["joshua-nun","Hoshea","numbers:13:16"]);
attribute("joshua-nun","narrator","tribe","Ephraim","The list of spies names Hoshea son of Nun under Ephraim. Moses called him Joshua.","numbers:13:8 numbers:13:16");
person("barnabas","Barnabas","Joseph, a Levite from Cyprus","Joseph_12","acts:4:36");aliases.push(["barnabas","Joseph","acts:4:36"]);
attribute("barnabas","narrator","tribe","Levi","Acts identifies Joseph, also called Barnabas, as a Levite from Cyprus.","acts:4:36");
more("barnabas","acts:13:2","Barnabas");more("paul","acts:13:2","Saul");
relation("barnabas","coworker","paul","acts:13:2","Acts","reported","The Holy Spirit’s words in Acts set Barnabas and Saul apart for a common work.");
person("gamaliel-teacher","Gamaliel","Teacher named in Paul’s account","Gamaliel_2","acts:22:3");
relation("gamaliel-teacher","teacher","paul","acts:22:3","Acts","reported","Paul describes his education at the feet of Gamaliel.");
person("alexander-coppersmith","Alexander","The coppersmith in Second Timothy","Alexander_4","2_timothy:4:14");
relation("alexander-coppersmith","opponent","paul","2_timothy:1:1 2_timothy:4:14","2 Timothy","reported","The letter’s speaker reports harm from Alexander in this setting.");
// Editions were read individually at these locators. Missing editions and other
// local wordings are omitted. Each entry must also reproduce its literal span.
export const editionAnchors=[];
function words(key,ref,word,editions) {
  for(const e of editions.split(" "))editionAnchors.push([key,ref,word,e]);
}
const ten="bsb kjv wbt asv erv web dbt drb slt ylt";
for(const [key,ref,word] of [
  ["jesus","john:10:23","Jesus"],["peter","matthew:4:18","Peter"],["peter","matthew:4:18","Simon"],
  ["andrew-peter","matthew:4:18","Andrew"],["paul","acts:13:9","Paul"],["paul","acts:13:9","Saul"],
  ["obed","ruth:4:22","Obed"],["david","ruth:4:22","David"],["moses","exodus:2:10","Moses"],
  ["caleb-jephunneh","numbers:13:6","Caleb"],["gamaliel-teacher","acts:22:3","Gamaliel"]
]) words(key,ref,word,ten);
words("jesse","ruth:4:22","Jesse","bsb kjv wbt asv erv web dbt slt ylt");words("jesse","ruth:4:22","Isai","drb");
words("jesus","acts:8:37","Jesus Christ","kjv wbt asv drb slt ylt");
words("samaritan-woman","john:4:7","woman of Samaria","kjv wbt asv erv web drb slt");
words("samaritan-woman","john:4:7","woman out of Samaria","ylt");words("samaritan-woman","john:4:7","woman comes out of Samaria","dbt");
words("pharaoh-daughter","exodus:2:10","Pharaoh's daughter","kjv asv erv dbt");
words("pharaoh-daughter","exodus:2:10","Pharaoh’s daughter","bsb wbt web slt");words("pharaoh-daughter","exodus:2:10","daughter of Pharaoh","ylt");

/* Individually read BSB list entries. The family/tribe headings, places and
   relatives in descriptors do not inherit membership. A repeated unresolved
   surface such as Malchijah in Ezra 10:25 is deliberately omitted. */
export const rosters = [
  ["1_chronicles:8",14,"Genealogy","Benjaminite family list","Named in the family lists of Benjamin.",[
    "Ahio Shashak Jeremoth","Zebadiah Arad Eder","Michael Ishpah Joha","Zebadiah Meshullam Hizki Heber",
    "Ishmerai Izliah Jobab","Jakim Zichri Zabdi","Elienai Zillethai Eliel","Adaiah Beraiah Shimrath",
    "Ishpan Eber Eliel","Abdon Zichri Hanan","Hananiah Elam Anthothijah","Iphdeiah Penuel",
    "Shamsherai Shehariah Athaliah","Jaareshiah Elijah Zichri"]],
  ["ezra:10",18,"Event","Ezra’s list","Named in Ezra’s account of men who had married foreign women.",[
    "Maaseiah Eliezer Jarib Gedaliah","","Hanani Zebadiah","Maaseiah Elijah Shemaiah Jehiel Uzziah",
    "Elioenai Maaseiah Ishmael Nethanel Jozabad Elasah","Jozabad Shimei Kelaiah Kelita Pethahiah Judah Eliezer",
    "Eliashib Shallum Telem Uri","Ramiah Izziah Mijamin Eleazar Benaiah","Mattaniah Zechariah Jehiel Abdi Jeremoth Elijah",
    "Elioenai Eliashib Mattaniah Jeremoth Zabad Aziza","Jehohanan Hananiah Zabbai Athlai","Meshullam Malluch Adaiah Jashub Sheal Jeremoth",
    "Adna Chelal Benaiah Maaseiah Mattaniah Bezalel Binnui Manasseh","Eliezer Isshijah Malchijah Shemaiah Shimeon","Benjamin Malluch Shemariah",
    "Mattenai Mattattah Zabad Eliphelet Jeremai Manasseh Shimei","Maadai Amram Uel","Benaiah Bedeiah Cheluhi","Vaniah Meremoth Eliashib",
    "Mattaniah Mattenai Jaasu","Shimei","Shelemiah Nathan Adaiah","Machnadebai Shashai Sharai","Azarel Shelemiah Shemariah",
    "Shallum Amariah Joseph","Jeiel Mattithiah Zabad Zebina Jaddai Joel Benaiah"]],
  ["nehemiah:10",1,"Event","Sealing the agreement","Listed among those who sealed the agreement in Nehemiah.",[
    "Nehemiah Zedekiah","Seraiah Azariah Jeremiah","Pashhur Amariah Malchijah","Hattush Shebaniah Malluch","Harim Meremoth Obadiah",
    "Daniel Ginnethon Baruch","Meshullam Abijah Mijamin","Maaziah Bilgai Shemaiah","Jeshua Binnui Kadmiel","Shebaniah Hodiah Kelita Pelaiah Hanan",
    "Mica Rehob Hashabiah","Zaccur Sherebiah Shebaniah","Hodiah Bani Beninu","Parosh Pahath-moab Elam Zattu Bani","Bunni Azgad Bebai",
    "Adonijah Bigvai Adin","Ater Hezekiah Azzur","Hodiah Hashum Bezai","Hariph Anathoth Nebai","Magpiash Meshullam Hezir","Meshezabel Zadok Jaddua",
    "Pelatiah Hanan Anaiah","Hoshea Hananiah Hasshub","Hallohesh Pilha Shobek","Rehum Hashabnah Maaseiah","Ahijah Hanan Anan","Malluch Harim Baanah"]],
  ["2_samuel:23",24,"Affiliation","David’s warriors","Listed among David’s warriors in Second Samuel.",[
    "Asahel Elhanan","Shammah Elika","Helez Ira","Abiezer Mebunnai","Zalmon Maharai","Heled Ittai","Benaiah Hiddai",
    "Abi-albon Azmaveth","Eliahba Jonathan","Ahiam","Eliphelet Eliam","Hezro Paarai","Igal Bani","Zelek Naharai","Ira Gareb","Uriah"]],
  ["romans:16",6,"Association","Greeting in Romans","Named in the closing greetings in Romans.",[
    "Mary","Andronicus Junia","Ampliatus","Urbanus Stachys","Apelles","Herodion","Tryphena Tryphosa Persis","Rufus",
    "Asyncritus Phlegon Hermes Patrobas Hermas","Philologus Julia Nereus Olympas"]]
];
