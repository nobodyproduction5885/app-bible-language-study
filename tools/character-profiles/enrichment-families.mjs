// Only the named participants in each passage-specific review are eligible.
// The parent and list may be in adjacent verses; repeat the parent's locator explicitly.
export const families = [
  // book/chapter, verse, named ancestor and people listed under that heading
  ["genesis:25", [[4,"Midian","Ephah Epher Hanoch Abida Eldaah"]]],
  ["genesis:35", [[24,"Rachel","Joseph Benjamin"]]],
  ["numbers:26", [[9,"Eliab","Nemuel Dathan Abiram"]]],
  ["1_chronicles:1", [[4,"Noah","Shem Ham Japheth"]]],
  ["1_chronicles:4", [[13,"Kenaz","Othniel Seraiah"],[13,"Othniel","Hathath Meonothai"],[16,"Jehallelel","Ziph Ziphah Tiria Asarel"],
    [17,"Ezrah","Jether Mered Epher Jalon"],[20,"Shimon","Amnon Rinnah Ben-hanan Tilon"]]],
  ["1_chronicles:6", [[1,"Levi","Gershon Kohath Merari"],[2,"Kohath","Amram Izhar Hebron Uzziel"],[3,"Amram","Aaron Moses Miriam"],
    [3,"Aaron","Nadab Abihu Eleazar Ithamar"],[16,"Levi","Gershom Kohath Merari"],[17,"Gershom","Libni Shimei"],
    [18,"Kohath","Amram Izhar Hebron Uzziel"],[19,"Merari","Mahli Mushi"]]],
  ["1_chronicles:7", [[19,"Shemida","Ahian Shechem Likhi Aniam"]]],
  ["1_chronicles:8", [[35,"Micah","Pithon Melech Tarea Ahaz"]]],["1_chronicles:9", [[41,"Micah","Pithon Melech Tahrea Ahaz"]]],
  ["1_chronicles:23", [[6,"Levi","Gershom Kohath Merari"],[8,"Ladan","Jehiel Zetham Joel"],[9,"Shimei","Shelomoth Haziel Haran"],
    [10,"Shimei","Jahath Zina Jeush Beriah"],[12,"Kohath","Amram Izhar Hebron Uzziel"],[13,"Amram","Aaron Moses"],
    [15,"Moses","Gershom Eliezer"],[21,"Merari","Mahli Mushi"],[21,"Mahli","Eleazar Kish"],[23,"Mushi","Mahli Eder Jeremoth"]]],
  ["1_chronicles:24", [[1,"Aaron","Nadab Abihu Eleazar Ithamar"],[20,"Amram","Shubael"],[20,"Shubael","Jehdeiah"],
    [22,"Shelomoth","Jahath"],[23,"Hebron","Jeriah Amariah Jahaziel Jekameam"],[24,"Uzziel","Micah"],
    [24,"Micah","Shamir"],[25,"Isshiah","Zechariah"],[26,"Merari","Mahli Mushi"],[26,"Jaaziah","Beno"],[30,"Mushi","Mahli Eder Jerimoth"]]],
  ["genesis:36", [
    [11,"Eliphaz","Teman Omar Zepho Gatam Kenaz"], [13,"Reuel","Nahath Zerah Shammah Mizzah"],
    [14,"Oholibamah","Jeush Jalam Korah"], [20,"Seir","Lotan Shobal Zibeon Anah"],
    [21,"Seir@20","Dishon Ezer Dishan"], [22,"Lotan","Hori Hemam"],
    [23,"Shobal","Alvan Manahath Ebal Shepho Onam"], [24,"Zibeon","Aiah Anah"],
    [25,"Anah","Dishon Oholibamah"], [26,"Dishon","Hemdan Eshban Ithran Cheran"],
    [27,"Ezer","Bilhan Zaavan Akan"], [28,"Dishan","Uz Aran"]
  ]],
  ["genesis:46", [
    [9,"Reuben","Hanoch Pallu Hezron Carmi"], [10,"Simeon","Jemuel Jamin Ohad Jachin Zohar Shaul"],
    [11,"Levi","Gershon Kohath Merari"], [12,"Judah","Er Onan Shelah Perez Zerah"], [12,"Perez","Hezron Hamul"],
    [13,"Issachar","Tola Puvah Job Shimron"], [14,"Zebulun","Sered Elon Jahleel"],
    [16,"Gad","Ziphion Haggi Shuni Ezbon Eri Arodi Areli"], [17,"Asher","Imnah Ishvah Ishvi Beriah Serah"],
    [17,"Beriah","Heber Malchiel"], [19,"Rachel","Joseph Benjamin"], [20,"Asenath","Manasseh Ephraim"],
    [21,"Benjamin","Bela Becher Ashbel Gera Naaman Ehi Rosh Muppim Huppim Ard"], [23,"Dan","Hushim"],
    [24,"Naphtali","Jahzeel Guni Jezer Shillem"]
  ]],
  ["exodus:6", [
    [14,"Reuben","Hanoch Pallu Hezron Carmi"], [15,"Simeon","Jemuel Jamin Ohad Jachin Zohar Shaul"],
    [16,"Levi","Gershon Kohath Merari"], [17,"Gershon","Libni Shimei"], [18,"Kohath","Amram Izhar Hebron Uzziel"],
    [19,"Merari","Mahli Mushi"], [20,"Jochebed","Aaron Moses"], [21,"Izhar","Korah Nepheg Zichri"],
    [22,"Uzziel","Mishael Elzaphan Sithri"], [23,"Elisheba","Nadab Abihu Eleazar Ithamar"],
    [24,"Korah","Assir Elkanah Abiasaph"]
  ]],
  ["numbers:27", [[1,"Zelophehad","Mahlah Noah Hoglah Milcah Tirzah"]]],
  ["1_samuel:14", [[49,"Saul","Jonathan Ishvi Malchishua Merab Michal"],[51,"Abiel","Kish Ner"]]],
  ["2_samuel:5", [[14,"David@13","Shammua Shobab Nathan Solomon"],[15,"David@13","Ibhar Elishua Nepheg Japhia"],[16,"David@13","Elishama Eliada Eliphelet"]]],
  ["1_chronicles:1", [
    [28,"Abraham","Isaac Ishmael"],[29,"Ishmael","Nebaioth Kedar Adbeel Mibsam"],[30,"Ishmael@29","Mishma Dumah Massa Hadad Tema"],
    [31,"Ishmael@29","Jetur Naphish Kedemah"],[32,"Keturah","Zimran Jokshan Medan Midian Ishbak Shuah"],
    [32,"Jokshan","Sheba Dedan"],[33,"Midian","Ephah Epher Hanoch Abida Eldaah"],[34,"Isaac","Esau Israel"],
    [35,"Esau","Eliphaz Reuel Jeush Jalam Korah"],[36,"Eliphaz","Teman Omar Zepho Gatam Kenaz Amalek"],
    [37,"Reuel","Nahath Zerah Shammah Mizzah"],[38,"Seir","Lotan Shobal Zibeon Anah Dishon Ezer Dishan"],
    [39,"Lotan","Hori Homam"],[40,"Shobal","Alvan Manahath Ebal Shepho Onam"],[40,"Zibeon","Aiah Anah"],
    [41,"Anah","Dishon"],[41,"Dishon","Hemdan Eshban Ithran Cheran"],[42,"Ezer","Bilhan Zaavan Akan"],[42,"Dishan","Uz Aran"]
  ]],
  ["1_chronicles:2", [
    [3,"Judah","Er Onan Shelah"],[4,"Tamar","Perez Zerah"],[5,"Perez","Hezron Hamul"],[6,"Zerah","Zimri Ethan Heman Calcol Dara"],
    [7,"Carmi","Achar"],[8,"Ethan","Azariah"],[9,"Hezron","Jerahmeel Ram Caleb"],[13,"Jesse","Eliab Abinadab Shimea"],
    [14,"Jesse@13","Nethanel Raddai"],[15,"Jesse@13","Ozem David"],[16,"Zeruiah","Abishai Joab Asahel"],
    [17,"Abigail","Amasa"],[17,"Jether","Amasa"],[18,"Azubah","Jesher Shobab Ardon"],
    [25,"Jerahmeel","Ram Bunah Oren Ozem Ahijah"],[26,"Atarah","Onam"],[27,"Ram","Maaz Jamin Eker"],
    [28,"Onam","Shammai Jada"],[28,"Shammai","Nadab Abishur"],[29,"Abihail","Ahban Molid"],[30,"Nadab","Seled Appaim"],
    [31,"Appaim","Ishi"],[31,"Ishi","Sheshan"],[31,"Sheshan","Ahlai"],[32,"Jada","Jether Jonathan"],
    [33,"Jonathan","Peleth Zaza"],[35,"Jarha","Attai"],[43,"Hebron","Korah Tappuah Rekem Shema"],
    [46,"Ephah","Haran Moza Gazez"],[47,"Jahdai","Regem Jotham Geshan Pelet Ephah Shaaph"],[48,"Maacah","Sheber Tirhanah"]
  ]],
  ["1_chronicles:3", [
    [1,"David","Amnon Daniel"],[2,"David@1","Absalom Adonijah"],[3,"David@1","Shephatiah Ithream"],
    [5,"Bathsheba","Shimea Shobab Nathan Solomon"],[6,"David","Ibhar Elishua"],[7,"David@6","Nogah Nepheg Japhia"],
    [8,"David@6","Elishama Eliada"],[19,"Pedaiah","Zerubbabel Shimei"],[19,"Zerubbabel","Meshullam Hananiah Shelomith"],
    [20,"Zerubbabel@19","Hashubah Ohel Berechiah Hasadiah Jushab-hesed"],[22,"Shemaiah","Hattush Igal Bariah Neariah Shaphat"],
    [23,"Neariah","Elioenai Hizkiah Azrikam"],[24,"Elioenai","Hodaviah Eliashib Pelaiah Akkub Johanan Delaiah Anani"]
  ]],
  ["1_chronicles:4", [[3,"Etam","Jezreel Ishma Idbash"],[6,"Naarah","Ahuzzam Hepher Temeni Haahashtari"],
    [7,"Helah","Zereth Zohar Ethnan"],[25,"Shaul","Shallum Mibsam Mishma"],[26,"Mishma","Hammuel Zaccur Shimei"]]],
  ["1_chronicles:7", [
    [1,"Issachar","Tola Puah Jashub Shimron"],[2,"Tola","Uzzi Rephaiah Jeriel Jahmai Ibsam Shemuel"],
    [3,"Uzzi","Izrahiah"],[3,"Izrahiah","Michael Obadiah Joel Isshiah"],[6,"Benjamin","Bela Becher Jediael"],
    [7,"Bela","Ezbon Uzzi Uzziel Jerimoth Iri"],[8,"Becher","Zemirah Joash Eliezer Elioenai Omri Jeremoth Abijah Anathoth Alemeth"],
    [10,"Jediael","Bilhan"],[10,"Bilhan","Jeush Benjamin Ehud Chenaanah Zethan Tarshish Ahishahar"],
    [13,"Naphtali","Jahziel Guni Jezer Shallum"],[16,"Maacah","Peresh"],[17,"Ulam","Bedan"],
    [18,"Hammolecheth","Ishhod Abiezer Mahlah"],[30,"Asher","Imnah Ishvah Ishvi Beriah Serah"],[31,"Beriah","Heber Malchiel"],
    [32,"Heber","Japhlet Shomer Hotham Shua"],[33,"Japhlet","Pasach Bimhal Ashvath"],[34,"Shemer","Ahi Rohgah Hubbah Aram"],
    [35,"Helem","Zophah Imna Shelesh Amal"],[36,"Zophah","Suah Harnepher Shual Beri Imrah"],
    [37,"Zophah@36","Bezer Hod Shamma Shilshah Ithran Beera"],[38,"Jether","Jephunneh Pispa Ara"],[39,"Ulla","Arah Hanniel Rizia"]
  ]],
  ["1_chronicles:25", [[2,"Asaph","Zaccur Joseph Nethaniah Asarelah"],[3,"Jeduthun","Gedaliah Zeri Jeshaiah Shimei Hashabiah Mattithiah"],
    [4,"Heman","Bukkiah Mattaniah Uzziel Shebuel Jerimoth Hananiah Hanani Eliathah Giddalti Romamti-ezer Joshbekashah Mallothi Hothir Mahazioth"]]],
  ["1_chronicles:26", [[2,"Meshelemiah","Zechariah Jediael Zebadiah Jathniel"],[3,"Meshelemiah@2","Elam Jehohanan Eliehoenai"],
    [4,"Obed-edom","Shemaiah Jehozabad Joah Sachar Nethanel"],[5,"Obed-edom@4","Ammiel Issachar Peullethai"],
    [7,"Shemaiah","Othni Rephael Obed Elzabad"],[10,"Hosah","Shimri"],[11,"Hosah","Hilkiah Tebaliah Zechariah"]]]
];

// Each roster names its participants and the context that identifies their task.
export const groups = [
  ["numbers:1","Census leadership","He was named to assist Moses and Aaron with the census as a tribal leader.","1:4 1:16",{
    5:"Elizur",6:"Shelumiel",7:"Nahshon",8:"Nethanel",9:"Eliab",10:"Elishama Gamaliel",11:"Abidan",12:"Ahiezer",13:"Pagiel",14:"Eliasaph",15:"Ahira"}],
  ["numbers:13","Exploring Canaan","Moses sent him from Paran as one of the tribal leaders to explore Canaan.","13:2 13:3",{
    4:"Shammua",5:"Shaphat",6:"Caleb",7:"Igal",8:"Hoshea",9:"Palti",10:"Gaddiel",11:"Gaddi",12:"Ammiel",13:"Sethur",14:"Nahbi",15:"Geuel"}],
  ["numbers:34","Land allotment","He was named to help apportion the Israelites’ inheritance in Canaan.","34:17 34:29",{
    19:"Caleb",20:"Shemuel",21:"Elidad",22:"Bukki",23:"Hanniel",24:"Kemuel",25:"Eli-zaphan",26:"Paltiel",27:"Ahihud",28:"Pedahel"}],
  ["numbers:27","Inheritance petition","She joined her sisters in asking for their father Zelophehad’s inheritance when he left no son.","27:2 27:3 27:4",{1:"Mahlah Noah Hoglah Milcah Tirzah"}],
  ["1_chronicles:15","Moving the ark","David summoned him as a head of a Levitical family to prepare for bringing up the ark.","15:11 15:12",{5:"Uriel",6:"Asaiah",7:"Joel",8:"Shemaiah",9:"Eliel",10:"Amminadab"}],
  ["1_chronicles:15","Cymbals","He was assigned to sound the bronze cymbals during the bringing up of the ark.","15:16",{19:"Heman Asaph Ethan"}],
  ["1_chronicles:15","Harps","He was assigned to play a harp according to Alamoth in the music for the ark.","15:16",{20:"Zechariah Aziel Shemiramoth Jehiel Unni Eliab Maaseiah Benaiah"}],
  ["1_chronicles:15","Lyres","He was assigned to lead the music with lyres according to Sheminith.","15:16",{21:"Mattithiah Eliphelehu Mikneiah Obed-edom Jeiel Azaziah"}],
  ["1_chronicles:15","Trumpets","He was one of the priests appointed to blow trumpets before the ark.","15:16",{24:"Shebaniah Joshaphat Nethanel Amasai Zechariah Benaiah Eliezer"}],
  ["1_chronicles:25","Temple music","His family performed music for the house of the LORD under the direction of their fathers.","25:1 25:6",{
    2:"Zaccur Joseph Nethaniah Asarelah",3:"Gedaliah Zeri Jeshaiah Shimei Hashabiah Mattithiah",
    4:"Bukkiah Mattaniah Uzziel Shebuel Jerimoth Hananiah Hanani Eliathah Giddalti Romamti-ezer Joshbekashah Mallothi Hothir Mahazioth"}],
  ["2_chronicles:17","Teaching in Judah","Jehoshaphat sent this party through the towns of Judah to teach with the Book of the Law.","17:7 17:8 17:9",{
    7:"Ben-hail Obadiah=Obadiah_5 Zechariah=Zechariah_9 Nethanel Micaiah",8:"Shemaiah Nethaniah Zebadiah Asahel Shemiramoth Jehonathan Adonijah Tobijah Tob-adonijah Elishama Jehoram"}],
  ["2_chronicles:29","Temple cleansing","He joined the Levites who assembled their relatives and cleansed the temple under Hezekiah.","29:15",{
    12:"Mahath=Mahath_1 Joel Kish Eden=Eden_1",13:"Shimri Jeuel Zechariah=Zechariah_14 Mattaniah=Mattaniah_4",14:"Jehiel Shimei Shemaiah Uzziel"}],
  ["2_chronicles:34","Temple repairs","He was among the Levites overseeing repairs to the temple under Josiah.","34:8 34:13",{12:"Jahath Obadiah Zechariah=Zechariah_15 Meshullam"}],
  ["2_kings:22","Consulting Huldah","He went with the king’s delegation to consult Huldah in Jerusalem about the words of the book.","22:12 22:13",{14:"Hilkiah=Hilkiah_2 Ahikam Achbor Shaphan=Shaphan_1 Asaiah"}],
  ["jeremiah:36","Appeal for the scroll","He urged Jehoiakim to spare the scroll while the king was burning it.","36:23",{25:"Elnathan=Elnathan_1 Delaiah Gemariah=Gemariah_1"}],
  ["acts:6","Daily distribution","The community selected him among the Seven and presented them to the apostles, who prayed and laid their hands on them.","6:2 6:3 6:6",{5:"Stephen Philip=Philip_3 Prochorus Nicanor Timon Parmenas Nicolas=Nicolas_1"}],
  ["acts:20","Journey with Paul","Acts names him among the traveling companions of Paul on the journey through Macedonia.","20:1 20:3",{4:"Sopater=Sopater_1 Aristarchus Secundus Gaius=Gaius_2 Timothy Tychicus Trophimus"}]
];
