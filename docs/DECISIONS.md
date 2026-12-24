# Rozhodnutí a ověřená fakta

Nové záznamy přidávej nahoru. Formát: datum, rozhodnutí, důvod, případně zdroj.

## 24. 12. 2026 — Veřejný návod `/veverka`

Richard: veřejná stránka se základním návodem, jak s veverkou mluvit a nastavit novou Wi-Fi.

| Rozhodnutí | Důvod |
| --- | --- |
| Bez hesla je jen přesná adresa `/veverka`, zbytek webu zůstává za `WEB_ACCESS_PASSWORD` | Hesla chrání placenou AI a administraci. Nová stránka se sama veřejnou nestane. |
| Stránka je statická, bez odkazů na chráněné stránky, bez hesel, jmen a adresy backendu | Přednačtení chráněného odkazu by vyvolalo přihlašovací okno. Heslo `setup_pass` má každý kus vlastní a předává se s hračkou. |

## 23. 12. 2026 — Osobnosti veverek a nastavení v administraci

Richard: v administraci má jít zvolit zrychlený režim a vůbec všechno; šest nových osobností pro
konkrétní lidi a jedna výchozí, která se raduje ze Secret Santy a vyzve ke změně osobnosti.

| Rozhodnutí | Důvod |
| --- | --- |
| Texty osobností jen v databázi, v repozitáři pouze obecná výchozí; testy a dokumentace mají smyšlená jména | Obsahují jména, práci a rodinu skutečných lidí a repozitář je veřejný. Backend je nepíše ani do logu. |
| Osobnosti jsou společné všem hračkám, hračka si jen pamatuje, kterou má | Kdo hračku dostane, se pozná až podle jména. „Vlastní popis“ u jedné hračky tím zanikl, nikdo ho nepoužíval. Zanikly i morčecí osobnosti pro dítě a pro babičku. |
| Přepíná krátká věta se jménem; samotné jméno jen u výchozí osobnosti | Výchozí se na jméno ptá. Jinde by přepínala každá věta, kde někdo jméno osloví. Čtvrtý pád („přepni na Zuzku“) a záměnu i/y v přepisu pozná backend sám. |
| Osobnost zařízení určuje databáze, paměť hračky jen bez ní | Jinak by se po smazání volby v administraci vrátila stará osobnost z hračky. |
| Pro dospělé vlastní pevná pravidla místo dětských | Dětská pravidla zakazují násilí a alkohol, s nimi nejde mluvit o historii ani detektivkách. Léky, akutní nebezpečí, osobní údaje a vymyšlené informace hlídají obě sady; v administraci je změnit nejde. |
| Délku odpovědi určuje osobnost (100 až 1 000 znaků), zvuk se posílá nejvýš 20 s před přehráváním | 800 znaků je asi minuta řeči, fronta ve firmwaru má 32 s a zbytek by zahodila. `maxResponseMs` je proto 80 s, firmware si ho bere z `welcome`. Zrušeno: `REPLY_MAX_CHARS`, `MAX_RESPONSE_MS`, `PERSONA`, `PIG_NAME`. |
| Zrychlený režim a přemýšlení modelu u každé hračky, limity výměn společné | Limity jsou pojistka proti nákladům za všechny hračky dohromady. |
| V administraci nejsou klíče, tajemství a technické hodnoty spojení | Klíče do databáze nepatří; chybná hodnota spojení by hračky odpojila a oprava na dálku by nešla. |

Ověřeno se skutečným `gpt-6-luna`: 31 odpovědí všech sedmi osobností, 70 vět, které mají přepnout,
11, které nemají, a 3 pro návrat k výchozí, bez chyby. Přepis (STT) skutečných jmen neověřen.

## 23. 12. 2026 — Kratší vymýšlení odpovědi

Richard: jak zkrátit vymýšlení odpovědi; z nabídnutých možností zvolil obě. Na hračce trvalo
v 7 odpovědích 0,41 až 1,70 s (medián 1,0 s).

Měření z cloudu, `gpt-6-luna`, 56 dotazů na variantu, čas do hotové první věty:

| Varianta | Medián | 9 z 10 do | Déle než 1 s |
| --- | --- | --- | --- |
| Původní | 0,74 s | 1,22 s | 11 z 56 |
| Zrychlený režim | 0,54 s | 0,93 s | 5 z 56 |
| Krátká první věta | 0,59 s | 0,90 s | 3 z 56 |
| Obojí | 0,42 s | 0,67 s | 3 z 56 |

| Rozhodnutí | Důvod |
| --- | --- |
| Zrychlený režim OpenAI (`service_tier: fast`) výchozí, vypne ho `LLM_FAST_MODE=false` | Stejný model, 2× cena (Luna 0,20 / 1,00 $ za 1M tokenů; developers.openai.com/api/docs/pricing). OpenAI konkrétní zrychlení neslibuje a při přetížení může požadavek vyřídit běžnou rychlostí za běžnou cenu. Ověřeno, že ho berou všechny tři nabízené modely. |
| První věta odpovědi nejvýš šest slov, ve všech osobnostech | Hračka začne mluvit, až je první věta hotová; dřív měla kolem 75 znaků. Zbytek se podle měření stihne připravit, než krátká věta dozní (108 odpovědí, odhad 70 ms na znak). |
| Hranice první části zůstává 24 znaků | Snížení na 16 by ušetřilo asi 0,05 s, ale samostatně by se četly velmi krátké věty. |
| Popisky modelů: Sol i 6.2 Sol asi o 0,3 s pomalejší než Luna | Ve zrychleném režimu s novým pokynem: Luna 0,51 s, Sol 0,81 s, 6.2 Sol 0,75 s (osobnost pro babičku, 12 až 24 dotazů). Nahrazuje čísla níže. |

Neudělané: spojení s OpenAI otevřené už během mluvení. Dvě nejpomalejší odpovědi hračky přišly po
pauze, příčina ale ověřená není.

## 23. 12. 2026 — Trhaný hlas, volba modelů, sledování rychlosti

Richard: po výměně hlasu v administraci se hlas v hračce začal trochu přeskakovat; ptá se, jestli
to není dotazem do databáze. Chce měnit modely v administraci a sledovat rychlost.

**Příčina trhání.** Firmware hraje první rámec hned a zásobu nemá. Skutečný proud hlasu ale chodí
po kouscích s prodlevami. Měření z cloudu s hlasy OpenAI (23. 12. 2026): bez zásoby se zaseklo 9 z 9
odpovědí o 73 až 382 ms, se zásobou žádná; začátek se zdržel o 0,27 až 0,61 s. S výchozím hlasem
ElevenLabs zatím jediná odpověď skutečné hračky: zásoba ji zdržela o 2 ms, databáze o 0 ms. Databáze zvuk trhat nemůže, čte se jednou před odpovědí.

| Rozhodnutí | Důvod |
| --- | --- |
| Zásobu dělá backend (`apps/backend/src/playout.ts`), ne firmware | Fronta v zařízení pojme 32 s zvuku, stačí poslat začátek najednou. Bez nahrávání firmwaru a platí i pro simulátor. |
| Zásoba 400 ms; hlasu pomalejšímu než řeč víc podle změřené rychlosti, nejvýš 1,5 s čekání | ElevenLabs uvádí u přehrávačů jako běžných 500 ms (elevenlabs.io/docs/eleven-api/concepts/latency). Rychlý hlas ji vyrobí za zlomek té doby. |
| Rámce odpovědi 64 ms místo 100 ms | Jeden rámec = jeden blok fronty ve firmwaru. Se 100 ms se bloky plnily neúplně a odpověď delší než asi 25 s by se do fronty nevešla. |
| Databáze smí odpověď zdržet nejvýš o 200 ms, pak platí poslední známé nastavení; hračka se načte už při připojení | Neon se po nečinnosti probouzí. Kolik se opravdu čekalo, je v záznamu rychlosti. |
| Modely se volí pro každou hračku ze seznamu v kódu (`apps/backend/src/providers/models.ts`) | Nový model jde zkusit na testovacím kusu. Volný text by dovolil model, který nefunguje. Ruší rozhodnutí z 10. 12. 2026, že model mění jen `LLM_MODEL`; proměnné zůstávají jako výchozí hodnoty. |
| V nabídce LLM `gpt-6-luna`, `gpt-6-sol`, `gpt-6.2-sol` | Medián do první věty z 12 dotazů: Luna 0,66 s, 6 Sol 0,66 s, 5.4 mini 0,70 s, 6.1 Terra 1,24 s, 6.2 Sol 1,34 s (uvažování vypnout nejde). Terra je pomalejší než Sol, mini končí dřív než řada 6. Ceny za 1M tokenů: Luna 0,10 / 0,50 $, Sol 2 / 10 $. |
| V nabídce hlasu `eleven_flash_v2_5`, `eleven_v4_turbo`, `eleven_multilingual_v2` | Flash i v4 Turbo mají v dokumentaci ~100 ms a 0,04 $ za 1 000 znaků, Multilingual 0,08 $. Dokumentace u v4 Turbo popisuje websocket, HTTP stream výslovně nepotvrzuje: nevyzkoušeno. Řeč OpenAI končí 6. 1. 2027. |
| Když vybraný hlas nebo model hlasu selže, hračka odpoví výchozím | Hlas může zaniknout nebo ho tarif nedovolí (hlasy z knihovny na Free přes API nejdou). Hračka nesmí oněmět; chyba je vidět v administraci. |
| Časy výměn v tabulce `exchanges` v Neonu, bez přepisů, nejvýš 20 000 | Na Vercelu proces brzy skončí a paměť s ním. Zapisuje se až po odpovědi. Původní latence v `/status` je zrušená. |

## 23. 12. 2026 — Nastavení každé hračky zvlášť

Richard: víc věcí měnit na webu, nastavení patří ke konkrétní hračce (bude jich asi pět), pokud
možno bez nahrávání firmwaru.

| Rozhodnutí | Důvod |
| --- | --- |
| Hračku určuje `client.id` (`atom-` + MAC adresa) | Posílá ho každý dosavadní firmware, nic se nemusí přidávat ani párovat. Poslední čtyři znaky jsou i v názvu hotspotu. |
| Nejdřív jen to, co používá backend: název, jméno, osobnost, hlas, tempo, výchozí rádio | Funguje hned s firmwarem 0.3.0. Hlasitost, mikrofon a wake-up slovo jsou hodnoty v zařízení a potřebují novou zprávu a firmware. |
| Nastavení se čte při začátku každé promluvy, ne při připojení | Změna platí od další věty. Čtení běží během mluvení, odpověď nezdržuje; po 3 s nebo při chybě databáze platí poslední známé hodnoty. |
| Volba osobnosti hlasem se ukládá i do databáze; vlastní popis se hlasem přepnout nedá | Jediný zdroj pravdy je databáze. Náhodné „tady kluk“ by jinak zahodilo popis, který správce napsal. |
| Vlastní popis nahrazuje jen osobnost, pravidla bezpečnosti platí vždy; věta „jsi plyšové morče“ v pravidlech je nově „jsi plyšová hračka“ | PRD 3.2. S popisem veverky by si prompt odporoval. |
| Seznam hlasů z ElevenLabs `GET /v2/voices`, hlasy kategorie `premade` označené jako dočasné | Výběr místo opisování ID. Klíč s omezenými právy ho nemusí dostat, pak jde ID vložit ručně (elevenlabs.io/docs/api-reference/voices/search, 23. 12. 2026). |

## 22. 12. 2026 — Rádio, aktualizace firmwaru na dálku, veverka

Richard: rádio a aktualizace zapsat do PRD a začít; novou verzi potvrzuje v administraci
a hračka si ji vezme, až se připojí. Z morčete bude veverka, osobnosti až v dalším kroku.

| Rozhodnutí | Důvod |
| --- | --- |
| Zařízení stahuje rádio i firmware **přímo**, ne přes backend | Vercel Hobby: funkce nejvýš 300 s, 10 GB Fast Origin Transfer měsíčně, „Proxies and VPNs“ jsou mezi zakázaným použitím (vercel.com/docs/limits/fair-use-guidelines, 22. 12. 2026). |
| Klient ohlásí v `hello.capabilities`, že umí `radio` a `firmware_update`; jinak ty zprávy nedostane | Starý firmware neznámou zprávu hlásí jako chybu. |
| Firmware se vydává na GitHub Releases, když se v `main` zvýší `PROJECT_VER`; zařízení ho dostane až po potvrzení v administraci | Vydání je bez ruční práce a nic neinstaluje. Artefakty z Actions chtějí přihlášení a po 30 dnech mizí. |
| Potvrzená verze v **Neon Postgres** (`DATABASE_URL`), jedna tabulka klíč–hodnota | PRD 2 Neon pro trvalou konfiguraci počítá a hodí se i na osobnosti. Paměť funkce na Vercelu nepřežije uspání. Vercel Blob: nové úložiště mimo PRD, po překročení limitu 30 dní nedostupné. |
| Oddíly: `ota_0` a `ota_1` po 3 MB, `otadata` za nimi, bez `factory`; `nvs` beze změny | `ota_0` leží na stejné adrese jako dřív `factory` a uložené nastavení přežije. Tabulku oddílů na dálku neměnit: výpadek proudu by desku vyřadil. |
| Návrat k předchozí verzi zapnutý v bootloaderu (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`), potvrzení až po `welcome` | Verze, která se nespojí s backendem, by už další opravu nestáhla. |
| Bez podpisu firmwaru | Klíč by ležel v tajemstvích téhož repozitáře, proti jeho zneužití by nepomohl. Jeden kus pro domácí použití; HTTPS a kontrolní součet stačí. |
| Dekodér `espressif/esp_audio_codec` (MP3, AAC) | Licence „Espressif Modified MIT“: zdarma, ale jen na čipech Espressif. To platí. |
| Stanice jen s HTTPS streamem, seznam v kódu backendu | Prohlížeč v simulátoru nešifrovaný zvuk nepustí. Streamy ověřené z cloudu 22. 12. 2026. |

## 10. 12. 2026 — Odpověď po částech a osobnosti morčete (protokol 1.7.0)

- **Odpověď po částech je výchozí.** Backend čte odpověď LLM průběžně (Responses API,
  `stream: true`), první větu (aspoň 24 znaků) pošle do TTS hned, zbytek jedním dalším voláním
  TTS, které začíná už během odesílání první části. Důvod: Richard chce kratší čekání na první
  zvuk. Nejvýš dvě volání TTS na odpověď, aby věty zněly souvisle. `REPLY_STREAMING=false`
  vrací původní průběh (Richardův požadavek). `response_start.text` nese první část,
  `response_end.text` celé znění; zařízení texty nepoužívá.
- **Osobnosti jsou tabulka promptů na backendu**, protokol přenáší jen identifikátor. Přepíná
  je krátká věta „já jsem babička“ (rozpozná backend z přepisu, odpoví už nová osobnost).
  **Osobnost si pamatuje klient** (NVS `persona`, v simulátoru localStorage) a posílá ji
  v `hello`. Důvod: backend nemá databázi; morče jako dárek jde přednastavit i souborem.
- **Pravidla bezpečnosti platí pro všechny osobnosti.** Osobnost mění jen popis, oslovení
  a styl řeči; u babičky zůstávají pravidla pro děti, protože poslouchat mohou i děti.
- **Texty osobností jsou ve veřejném repozitáři**, proto bez jmen a osobních údajů.
- **Signál po wake-up slovu se nepřidává**, už existuje (`listening`, 130 ms). Firmware nově
  po zapnutí zesilovače hraje 60 ms ticha, aby náběh zesilovače signál nespolkl (odhad,
  na desce nezměřeno).

## 10. 12. 2026 — Ladění na desce bez nového firmwaru, příkaz hlasitosti (protokol 1.6.0)

- **Ladicí hodnoty v NVS.** Hlasitost, zesílení mikrofonu, práh řeči, práh wake-up slova,
  ticho a čekání na další otázku čte firmware při startu z NVS (text s celým číslem), Kconfig
  dává výchozí hodnoty. Důvod: Richard ladí na desce a nechce kvůli každé hodnotě nový firmware.
- **Hlasitost je stupeň 0–10** (0 = ticho, 8 = 0 dB kodeku, krok 3 dB) místo decibelů. Důvod:
  stejné číslo se dá říct hlasem i napsat do souboru.
- **Příkaz „hlasitost N“** rozpozná backend stejně jako ostatní příkazy (bez LLM) a pošle
  `play_local_sound` s novým nepovinným polem `volume`. Zařízení hodnotu nastaví a uloží samo.
  Důvod: backend nemá databázi a nastavení patří zařízení; staré klienty pole ignorují,
  proto jen vedlejší verze protokolu. Richard to výslovně chtěl (PRD lokální příkazy na čipu
  nechce; tohle je příkaz přes backend).
- **Zvukové signály po startu** (jedno kvíknutí = firmware běží, dvě = Wi-Fi) na Richardovo
  přání, pro hledání závad bez logu.
- **LED nejde.** Zelenou LED řídí pomocný čip PMS150G (reset a režim nahrávání), ne GPIO
  ESP32; řadič RGB LED LP5562 je neosazený. Zdroj: schéma `Sch_M5_AtomS3R_v0.4.1.pdf`.
- **Práh řeči zůstává 20 ‰.** Zvýšení na 40 ‰ Richard odmítl; na desce jde změnit klíčem
  `speech_thr`.
- **Model LLM se dál nastavuje jen proměnnou `LLM_MODEL`.** Změna z administrace by
  potřebovala trvalé úložiště, které projekt nemá; zatím jen návrh. (Změněno 23. 12. 2026.)

## 12. 12. 2026 — Nastavení z mobilu, více Wi-Fi sítí, hotspot

Richard: nastavení morčete přes jeho IP adresu z mobilu, více Wi-Fi sítí, heslo v souboru
nastavení, soubor jako `.txt`. Editor person (Neon) a nahrávky hlasů zatím ne.

| Rozhodnutí | Důvod |
| --- | --- |
| Stránku nastavení servíruje samo morče (`esp_http_server`, port 80), ne backend | Funguje i bez internetu a v hotspotu; Wi-Fi hesla se neposílají na server (PRD 5). |
| Přístup jen s heslem `setup_pass` z NVS (HTTP Basic, 8–63 znaků); bez něj stránka ani hotspot neběží | Richard chce heslo v souboru nastavení. Stejné heslo má hotspot (WPA2), žádné výchozí heslo ve firmwaru. |
| Obyčejné HTTP, kontrola hlavičky Origin, tajné hodnoty se nezobrazují | TLS s důvěryhodným certifikátem v místní síti nejde; riziko odposlechu ve vlastní Wi-Fi je zapsané v návodu. |
| Až 5 sítí v klíčích `wifi_ssid`, `wifi_ssid2` … `wifi_ssid5`; vybírá se nejsilnější známá síť z hledání | Zpětně slučitelné s dosavadním souborem; přenos mezi domácnostmi bez přehrávání (PRD 3.4). |
| Hotspot `Morce-XXXX` po dvou hledáních bez známé sítě nebo po držení tlačítka 5 s; bez captive portálu, adresa 192.168.4.1 | PRD 3.4. Captive portál (DNS) je další kód; adresa je v návodu. |
| Po uložení restart | Všechna nastavení se čtou jednou při startu; nejjednodušší a vratné. |
| `espressif/mdns` 1.15.1 (Apache-2.0, ověřeno v `license.txt` balíku) pro `morce.local` | IP adresa se bez displeje špatně zjišťuje. |
| Soubor nastavení se jmenuje `nastaveni.txt` | Formát se nemění; generátor NVS příponu neřeší (ověřeno). |

## 11. 12. 2026 — Záložní wake-up slovo „Ahoj“

Richard: „Můžeme zkusit natrénovat ještě wake-up word jenom ‚Ahoj‘ … chci to jako zálohu“,
s přepínáním nastavením.

| Rozhodnutí | Důvod |
| --- | --- |
| Druhý samostatný model `wakeword/models/ahoj.tflite`, stejný postup, data i licence jako „Ahoj morče“ (jen nekomerčně); 1 074 požadavků OpenAI TTS | Jeden model microWakeWord zná jedno slovo. Hlavní model „Ahoj“ naopak odmítá, nejde jen snížit práh. |
| Negativa modelu „Ahoj“ jsou zvukově podobná slova, ne věty „Ahoj mami“ | Po „Ahoj“ model neví, co přijde; každé „Ahoj …“ ho spustí. S tím se počítá, je to záloha. |
| Oba modely jsou ve firmwaru (2 × 62 kB), běží vždy jen jeden; vybírá klíč `wake_word` v NVS (`ahoj_morce` výchozí, `ahoj`), výchozí volba v Kconfig | Přepnutí bez nového firmwaru. Dva modely současně by zdvojily výpočet a paměť bez užitku. |
| Model „Ahoj“: okno 10 inferencí, manifest 0,90, výchozí práh na desce 0,80 | `evaluate.py`: jediné okno s nejvýš 0,5 falešného spuštění za hodinu čtené řeči. Na desce níž ze stejného důvodu jako u „Ahoj morče“ (skutečný hlas dává nižší pravděpodobnosti); neověřeno. |
| `audio-metadata` připnuté na 0.11.1 | Verze 0.12.0 v `requirements-train.txt` na PyPI neexistuje, instalace padala. |

## 10. 12. 2026 — Wake-up slovo ve firmwaru (předstih fáze 5)

Richard po prvním povídání s deskou: „můžeme zkusit ten wake-up word“.

| Rozhodnutí | Důvod |
| --- | --- |
| Model běží přes `espressif/esp-tflite-micro` 1.4.4 a příznaky počítá `esphome/esp-micro-speech-features` 1.2.3 (obojí Apache-2.0, ověřeno v souborech `LICENSE` stažených balíků; s tflite-micro přichází `espressif/esp-nn` 1.6.0, Apache-2.0) | Stejné knihovny jako komponenta micro_wake_word v ESPHome, pro kterou je formát modelu určený. Kód detektoru je vlastní (`components/guineapig_wakeword`), z ESPHome je převzatý jen postup: nastavení příznaků, škálování na int8, seznam operací, okno pravděpodobností. |
| Detektor nezná ESP-IDF a překládá se i v hostových testech proti stejným balíkům (TFLM s referenčními jádry) | Jde ověřit na nahrávkách z `wakeword/fixtures` bez desky; na PC dává stejné výsledky jako `check_model.py`. |
| Mikrofon běží v klidu pořád a zvuk jde detektoru v úloze mikrofonu; během přehrávání a 300 ms po něm ne | AEC není, morče se nesmí spustit vlastním hlasem. Automat wake-up slovo mimo `idle` stejně ignoruje. |
| Výchozí práh na desce 0,70 (Kconfig `GUINEAPIG_WAKE_WORD_CUTOFF_PERMILLE`), manifest modelu dál 0,97 | Jediné měření skutečným hlasem je Richardovo na PC, kde fungovalo 0,7. Firmware loguje „skoro“ od 0,3, aby šel práh doladit. |
| Zesílení mikrofonu výchozí 36 dB (dřív 24) | Změřeno na desce: řeč z 30 cm dávala bloky 30–40 ‰, těsně nad prahem řeči 20 ‰. |
| Čtení z I2S se bere jako dva prokládané kanály (mikrofon, reference přehrávání), i když je slot nastavený mono | Změřeno na desce; příčinu v ovladači jsem nedohledal. Řádek `mikrofon:` v logu by změnu chování ukázal. |

## 10. 12. 2026 — Přihlášení zařízení: roční token (protokol 1.5.0)

Richard: „udělej to co nejjednodušší“.

| Rozhodnutí | Důvod |
| --- | --- |
| Token `kind: "device"` smí platit 366 dní (ostatní dál nejvýš 24 h), stejný formát i tajemství `SESSION_TOKEN_SECRET` | Žádný nový mechanismus v backendu ani ve firmwaru: firmware už token z NVS (`device_token`) posílá v `hello`. |
| Token vydává administrace webu tlačítkem (`POST /api/device-token`, za heslem webu) a rovnou ukáže obsah `nastaveni.csv` | Richard nemusí instalovat Node.js ani znát tajemství; web ho už má. |
| Žádný seznam zakázaných zařízení ani tajemství pro každý kus; zneplatnění = výměna `SESSION_TOKEN_SECRET` | Nejjednodušší pro jedno morče doma. Kdo token z desky vyčte, může rok volat backend; škodu omezuje denní limit. Před druhým kusem nebo předáním morčete mimo domácnost přehodnotit. |
| Token po roce vyprší a je potřeba zapsat nový | Přijatelné pro prototyp; obnova bez USB přijde s provisioningem. |

## 10. 12. 2026 — Fáze 4: ovladač kodeku ES8311

První zkouška na desce: reproduktor hrál jen do odpojení napájení (nastavení kodeku zbylé
z továrního firmwaru), potom mlčel.

| Rozhodnutí | Důvod |
| --- | --- |
| Kodek ES8311 nastavuje komponenta `espressif/esp_codec_dev` 1.6.2 (Apache-2.0, ověřeno v souboru `LICENSE` staženého balíku; registr uvádí „Custom“) | Oficiální ovladač Espressif, podporuje ESP-IDF 6 a nový ovladač I2C; stejnou komponentu používá pro tuto desku XiaoZhi. Komponenta `espressif/es8311` ESP-IDF 6 nepodporuje. Vlastní zápis registrů naslepo by byl riskantnější. |
| Z komponenty se používá jen ovladač kodeku (I2C); tok dat I2S a spínání zesilovače zůstávají v `guineapig_audio` | Nejmenší změna kódu, který na desce už prokazatelně hrál. |
| Hlasitost a zesílení mikrofonu v Kconfig (`GUINEAPIG_SPEAKER_VOLUME_DB` výchozí 0 dB, `GUINEAPIG_MIC_GAIN_DB` výchozí 24 dB) | Richard hlásil tichý zvuk; hodnoty jsou odhad k doladění na desce. |

## 6. 12. 2026 — Wake-up slovo „Ahoj morče“: první model (jen syntetická data)

Richard schválil trénink v cloudu s měřením, skript pro test na PC a placené vzorky OpenAI TTS
(odhad pod 1 USD). Vlastní nahrávky hlasů až později. Postup a čísla: `wakeword/README.md`.

| Rozhodnutí | Důvod |
| --- | --- |
| Fráze „Ahoj morče“ místo pracovního „Hej morče“ (PRD 3.3 upraveno) | Richardova volba. Čtyři slabiky jsou na detekci lepší než samotné „Morče“. |
| microWakeWord (OHF-Voice/micro-wake-word, commit 4665173, Apache-2.0), architektura mixednet a parametry z jeho notebooku, model v kvantovaném TFLite se stavem | Stejný formát jako modely ESPHome pro ESP32-S3; kód se nepřebírá, jen se spouští mimo repozitář. |
| Vzorky: 3 české hlasy Piper (lokálně) a 10 hlasů OpenAI `gpt-4o-mini-tts` s pokyny ke stylu; hlasy `ballad`, `cedar`, `marin` jen na test | Piper má jen dva české mluvčí, rozmanitost dodají hlasy OpenAI. Vyhrazené hlasy dávají poctivý odhad falešných odmítnutí. |
| 34 podobných vět jako negativa („Ahoj“, „Ahoj mami“, „Ahoj moře“, „Morče“, „Hořčice“ …) a česká řeč FLEURS | Model se nemá spouštět na pozdrav ani na slovo „morče“ v hovoru. |
| Práh 0,97 a okno 7 inferencí (210 ms) podle `evaluate.py` během pymicro-wakeword na vyhrazených datech: nejméně falešných odmítnutí při nejvýš 0,5 falešného spuštění za hodinu české řeči, ze stejně dobrých prahů (0,94–0,99) prostřední | Stejný běh jako na PC. Okno aspoň 3, aby nespouštěla jedna špička; prostřední práh nechává rezervu pro skutečné hlasy, které dají jiné pravděpodobnosti. |
| Test na PC: `listen.py` přes pymicro-wakeword 2.5.0 (Apache-2.0) a sounddevice 0.5.6 (MIT) | Richard vyzkouší model svým hlasem bez desky; stejné příznaky (microfrontend) i model jako na zařízení. |
| Model jen pro **nekomerční** použití | Negativní spektrogramy `kahrendt/microwakeword` jsou CC BY-NC 4.0 (ověřeno na Hugging Face). |
| Ověřené licence dat: FLEURS CC BY 4.0, AudioSet (`agkphysics/AudioSet`) CC BY 4.0, FMA xsmall (`mchl914/fma_xsmall`) MIT, Piper hlasy `jirka` CC0 a `kasandra` CC BY 4.0, Piper GPL-3.0 (jen nástroj); MIT impulzní odezvy (`davidscripka`) licenci neuvádějí | Do repozitáře jdou jen skripty, model a manifest; data a vzorky zůstávají mimo. |
| Připnuté `datasets==3.6.0` | Verze 4+ dekóduje audio přes torchcodec (PyTorch); microWakeWord verzi nepřipíná. |
| `tensor_arena_size` 45 000 B (odhad, ověřit na desce) | Oficiální modely ESPHome mají arénu 2,1–2,3× větší než součet proměnných tenzorů; náš model má 17 963 B (Okay Nabu 16 075 B, aréna 37 000 B), tedy asi 41 kB plus rezerva. Skutečnou potřebu ukáže až TFLM na ESP32-S3. |
| Zatím ne: nahrávky skutečných hlasů, simulátor v prohlížeči s modelem, model ve firmwaru | Richard: vlastní nahrávky později. Nahrávky dětí nikdy do veřejného repozitáře. |

## 6. 12. 2026 — Konverzace: další otázka po odpovědi (protokol 1.4.0)

Richardovo přání po prvním vyzkoušení se skutečným mikrofonem: po odpovědi má morče chvíli
čekat na další otázku (výchozí 5 s, nastavitelné) a když řeč nezazní, skončit krátkým kviknutím.

| Rozhodnutí | Důvod |
| --- | --- |
| Po odpovědi na promluvu ukončenou tichem (wake-up slovo, tlačítko) morče bez signálu poslouchá další otázku: nová výměna s `trigger: follow_up` | Jedno wake-up slovo na celou konverzaci. Bez signálu, aby rozhovor plynul. Mikrofon se zapne až po dohrání odpovědi, takže morče neslyší samo sebe (AEC zatím není). |
| Čekání na řeč po odpovědi: výchozí 5 s; v simulátoru nastavení 0–10 s (0 = vypnuto), ve firmwaru Kconfig `GUINEAPIG_FOLLOW_UP_MS`. Po aktivaci dál pevných 5 s | Horní mez 10 s: čekání se počítá do délky promluvy (`maxUtteranceMs` 15 s), na otázku zbude aspoň 5 s. |
| Když řeč nezazní, klient pošle `cancel` s důvodem `no_speech` a morče krátce kvíkne (`squeak`); platí i pro poslech po aktivaci | Dřív šlo ticho na backend a vrátilo chybu `no_speech` se zvukem chyby. Zrušení před `audio_end` nevolá STT ani jiné placené API a nečerpá denní limit (ten se odečítá až při zpracování). |
| Push-to-talk konverzaci nezačíná; tlačítko a Stop ji kdykoli ukončí | Push-to-talk končí ručně; další otázka bez tlačítka by byla jiný režim. |
| Když se spojení během dohrávání obnovuje (4006, `standby`), další otázka počká na spojení jako aktivace, jen bez signálu | Na Vercelu se dlouhé spojení obnovuje (po 200 s) právě na konci výměny. |
| Protokol 1.4.0 (na drátě dál verze 1): spouštěč `follow_up`, důvod zrušení `no_speech` | Backend a log rozliší další otázku a zrušení kvůli tichu. Starší backend by nové hodnoty odmítl (`invalid_message`), backend se ale nasazuje spolu s webem z `main`. |
| Firmware má stejný detektor řeči podle hlasitosti v C++ jádře (prahy v Kconfig) | Stejné chování v simulátoru i na desce; prahy pro mikrofon Atomu jsou neověřené (fáze 4). |
| Zatím ponecháno: chyba backendu `no_speech` (zvuk bez rozpoznaných slov) dál hraje zvuk chyby | Automat zná jen `response_end error` bez kódu; sjednocení s kviknutím by byla další změna automatu. |

## 6. 12. 2026 — Fáze 3: firmware

| Rozhodnutí | Důvod |
| --- | --- |
| ESP-IDF v6.1.1 připnuté v `firmware/esp-idf-version.txt` (jediný zdroj pro CI i README); CI builduje přes `espressif/esp-idf-ci-action` v1.2.0 a ukládá i sloučený obraz pro nahrání od 0x0 | AGENTS.md: připnout ESP-IDF; podmínka fáze 3 (flashovatelné artefakty z CI). |
| Jádro firmwaru je čisté C++17 bez ESP-IDF, výjimek a RTTI; automat, klient a kodek jsou port TypeScriptu a sdílené fixtures jsou smlouva mezi TS a C++ | Jedno chování v simulátoru i na desce; jádro jde testovat na PC (hostové testy). |
| Síť, audio a úložiště jsou adaptéry za rozhraními `Transport`, `AudioPort`, `SettingsStore`; v testech falešné implementace | PRD fáze 3: oddělené adaptéry; ovladače se nesmí ladit naslepo. |
| JSON přes cJSON (na desce registr `espressif/cjson` ==1.7.19~2, na PC cJSON v1.7.19, MIT) se striktní předkontrolou a ručně přepsanými pravidly zod | ESP-IDF 6 už komponentu json nemá; zprávy se musí validovat stejně jako v TS. |
| WebSocket přes `espressif/esp_websocket_client` ==1.8.0 (Apache-2.0) s vypnutým automatickým reconnectem | Reconnect a backoff řídí jádro stejně jako TS klient (včetně 4005/4006). |
| Hostové testy: doctest v2.5.3 (MIT) přes FetchContent; fixtures se čtou za běhu z `packages/protocol/fixtures` | Žádné kopie fixtures, které by se rozešly. |
| Jedna smyčka událostí v hlavní úloze, časovače jako deadliny v `tick()`; ostatní úlohy jen posílají události do fronty | Stejný model jako čistý automat; žádné souběžné změny stavu. |
| Oddíly: nvs + phy_init + factory 3 MB, zbytek 8 MB flash volný pro OTA; 8 MB Octal PSRAM zapnutá | Deska ESP32-S3-PICO-1-N8R8 (docs.m5stack.com, datasheet Espressif). |
| Wi-Fi, adresa backendu a token jen v NVS desky (jmenný prostor `guineapig`); adresa backendu i v Kconfig s prázdným výchozím | Repozitář je veřejný; provisioning portál až ve fázi 4. |
| Lokální zvuky z `assets/sounds` se do firmwaru vkládají přes `EMBED_FILES` | Stejné soubory jako v simulátoru, bez kopií. |
| Audio na desce 16 kHz podle protokolu; inicializace kodeku ES8311 a ladění pinů odloženy do fáze 4 | Bez desky nejde ověřit; piny převzaty jako fakta z docs.m5stack.com a z konfigurace firmwaru XiaoZhi (MIT), žádný převzatý kód. |

## 6. 12. 2026 — Backend na Vercelu (vedle Railway)

| Rozhodnutí | Důvod |
| --- | --- |
| Celý backend jako jedna Vercel Function `apps/backend/api/ws.js` (výchozí export `http.Server` s `ws`), přepisy `/ws`, `/healthz`, `/status` → `/api/ws?route=…` | Postup z dokumentace Vercelu (WebSockets ve Functions, Fluid compute). Stejný kód jako na Railway; směrování podle posledního segmentu cesty nebo `route` funguje před přepisem i po něm. |
| Funkce importuje zkompilované `dist/` (build z kořene monorepa), `outputDirectory: public` s `robots.txt` | Deterministický JS bez spoléhání na překlad TypeScriptu Vercelem; preset Other potřebuje výstupní adresář. Lokální `vercel build` (CLI 68.6.0) prošel a funkce obsahuje `packages/protocol` i `ws`. |
| Region `fra1` pro backend i web, `maxDuration` 300 s | Nejbližší region pro Česko; 300 s je maximum Hobby. |
| Pojistka nasazení i podle `VERCEL_ENV` (`production`, `preview`) | Stejně jako na Railway: bez tajemství tokenů a originů backend nenaběhne. `vercel dev` (`development`) ji nespouští. |
| Railway zůstává jako alternativa (IaC zachovává proměnné AI přes `preserve()`) | Richard chce mít obě možnosti; Railway nemá limit délky spojení. |

## 6. 12. 2026 — Skuteční poskytovatelé AI

API ověřené v oficiální dokumentaci 6. 12. 2026 (OpenAI developers.openai.com/api, ElevenLabs
elevenlabs.io/docs). Volání přes `fetch` bez SDK: méně závislostí a v testech jde `fetch`
podstrčit.

| Rozhodnutí | Důvod |
| --- | --- |
| Výchozí STT ElevenLabs `scribe_v3` | Čeština je v dokumentaci ve skupině „Excellent (≤5 % WER)“; bere surové PCM 16 kHz (`file_format=pcm_s16le_16`, nižší latence); 0,20 $/h. OpenAI `gpt-transcribe` (0,0045 $/min) češtinu výslovně neuvádí; volitelně `STT_PROVIDER=openai`. |
| Výchozí LLM OpenAI `gpt-6-luna`, `reasoning.effort: none`, `store: false` | Richardova volba OpenAI. Luna je nejlevnější (0,10 / 0,50 $ za 1M tokenů) a `none` dokumentace doporučuje pro hlas. `gpt-5-mini` končí 11. 12. 2026, náhrada `gpt-6.1-terra` je volitelná přes `LLM_MODEL`. Bez `store: false` OpenAI drží odpovědi 30 dní. |
| Výchozí TTS ElevenLabs `eleven_flash_v2_5`, `pcm_16000` | Richardova volba ElevenLabs; ~100 ms, čeština, PCM přímo ve formátu protokolu. Free tier: 20 000 znaků měsíčně, bez komerční licence. |
| ~~`TTS_VOICE` je pro ElevenLabs povinné, výchozí hlas v kódu není~~ (nahrazeno níže) | Výchozí (premade) hlasy ElevenLabs končí 31. 12. 2026 a mají je jen účty založené před březnem 2026; Voice Library přes API na Free tieru nejde. Trvalá cesta na Free: vlastní hlas z Voice Design. |
| Dočasný výchozí hlas ElevenLabs Jessica (`cgSgspJ2msm6clMCkdW9`), když `TTS_VOICE` chybí | Richard chce začít bez vlastního hlasu. Jessica je mladý hravý ženský hlas (nejblíž morčeti mezi výchozími). Platí jen do 31. 12. 2026 a jen pro účty založené před březnem 2026; backend při startu loguje varování `tts_temporary_voice`. Náhrada Infinity (Jade, `g7LVvkPWALzPxOQbF6OE`) je ve Voice Library, kterou Free tier přes API nepoužije (podle dokumentace pro komunitní hlasy, pro Infinity neuvedeno), proto ji nedáváme jako výchozí. Po 31. 12. 2026 je nutný vlastní hlas z Voice Design. |
| OpenAI TTS (`gpt-4o-mini-tts`) jen jako volba, převzorkování 24 → 16 kHz | `/v1/audio/speech` OpenAI vypíná 6. 1. 2027 (náhrada jen přes Realtime API). |
| Pravidla pro děti pevně v systémovém promptu, osobnost a jméno volitelné (`PERSONA`, `PIG_NAME`) | PRD 3.2: obsahová pravidla jsou požadavek, osobnost je nastavitelná. Odpověď bez formátování a emoji, nejvýš `REPLY_MAX_CHARS` znaků (hlídá i cenu TTS). |
| Odmítnutí modelu → vlídná náhradní věta; chyba API → `stt_failed` / `llm_failed` / `tts_failed` s HTTP kódem, bez klíče | Dítě dostane odpověď; Richard v simulátoru vidí, co selhalo. |
| ElevenLabs používá data ke zlepšování modelů; vypnout v účtu: Terms and privacy → Data use | `enable_logging=false` je jen pro enterprise. OpenAI data z API netrénuje. |

## 6. 12. 2026 — Úsporný režim spojení (kvůli Vercelu)

Richard zvolil pro start Vercel a ElevenLabs; Railway zůstává jako alternativa.

| Rozhodnutí | Důvod |
| --- | --- |
| Spojení na vyžádání: backend zavře nečinné spojení kódem 4005, klient se připojí až při další aktivaci | Na Vercelu (Fluid compute) se platí za celou dobu otevřeného spojení (Provisioned Memory, Hobby 360 GB-h/měsíc). Jedna karta otevřená celý den by limit Hobby týmu vyčerpala a Vercel by pozastavil všechna jeho nasazení. |
| Obnova spojení kódem 4006 mezi výměnami, klient se hned připojí znovu | Funkce na Vercelu Hobby smí běžet nejvýš 300 s; obnova po 200 s nechá rezervu na rozběhnutou výměnu. |
| Výchozí `IDLE_DISCONNECT_MS=120000`, `MAX_CONNECTION_MS=200000` jen při `VERCEL`, jinde vypnuto | Railway a lokální běh limit délky spojení nemají; budoucí zařízení tam může držet spojení stále. |
| Nový stav sítě `standby` v automatu zařízení; připojování po zapnutí, ze standby a obnova nejsou výpadek | Aktivace ve standby hraje signál `listening` během připojování a poslech začne až po `welcome`; signál offline zazní jen při skutečném selhání. Hlídač `connecting` (`helloTimeoutMs` + 5 s). |
| Protokol 1.3.0 (na drátě dál verze 1) | Nové kódy zavření jsou zpětně slučitelné: starší klient se po 4005/4006 jen znovu připojí s backoffem. |

## 6. 12. 2026 — Fáze 2: příkazy a stavový automat

| Rozhodnutí | Důvod |
| --- | --- |
| Příkaz = krátká rozkazovací věta ze seznamu sloves (po odstranění oslovení a zdvořilostí); jinak LLM | Spolehlivé bez dalšího modelu; „Proč pískáš?“ nebo „Zapískej písničku“ nesmí spustit zvuk místo odpovědi. |
| Seznam lokálních zvuků v protokolu, neznámý název → `squeak` | Zařízení a backend se shodnou na názvech; nové zvuky nerozbijí starší firmware. Verze protokolu na drátě zůstává 1 (balíček 1.1.0). |
| Stavový automat zařízení jako čistá funkce + JSON scénáře | Stejné chování v simulátoru i firmwaru (PRD fáze 3: hostové testy); sdílí se specifikace a data, ne kód. |
| Hlídací časovač na klientu (poslech, zpracování, odpověď) | Výpadek backendu bez zavření spojení nesmí klienta zablokovat (PRD fáze 2). |
| Bez sítě: wake-up slovo → náhodný zvuk, tlačítko → signál `offline` | PRD 3.3; tlačítko slouží i k diagnostice. |
| Lokální zvuky jako syntetické WAV 16 kHz mono z deterministického generátoru (`assets/sounds/generate.mjs`), licence CC0 | Žádné cizí licence ani nahrávky lidí; stejné soubory půjdou do flash zařízení. Skutečné morčecí nahrávky je mohou nahradit se záznamem licence. |
| Simulátor řízený automatem `deviceStep`; řadič jen hlásí události a provádí akce | Simulátor ověřuje stejné chování, jaké bude mít firmware; žádná druhá logika v UI. |
| Zvuky se v simulátoru načtou při zapnutí a pak hrají bez sítě | Odpovídá flash v zařízení; offline reakce nepotřebuje backend ani web. |
| Pojistka přehrávání: když prohlížeč zvuk nedohraje, `playback_done` po očekávané délce + 1,5 s | Uspaná karta nebo zablokovaný AudioContext nesmí morče zaseknout. |
| `/status` chráněný tokenem `kind: admin` podepsaným stávajícím `SESSION_TOKEN_SECRET` | Žádné další tajemství; token vzniká jen na serveru webu (za heslem webu) a platí 60 s. WebSocket ho odmítne. |
| Statistiky jen v paměti backendu, bez přepisů | PRD 5 (nelogovat přepisy); pro mock a první testy stačí, restart je vynuluje. |
| Denní limit se počítá při začátku zpracování, před přepisem (i u `no_speech`) | STT je placené i u ticha; limit má chránit náklady. |
| Nastavení simulátoru v `localStorage` | Simulátor nemá účty; nastavení zařízení z administrace až se zařízením. |

## 6. 12. 2026 — Fáze 1: nasazení

| Rozhodnutí | Důvod |
| --- | --- |
| Railway konfigurovat přes Infrastructure as Code `.railway/railway.ts` (balíček `railway` 3.20.3, MIT) | `railway.json` / `railway.toml` jsou podle dokumentace zastaralé, nové služby je nepodporují a od 1. 1. 2027 se přestanou číst. |
| Backend jako služba sdíleného monorepa: instalace z kořene, build jen protokolu a backendu, watch paths | Backend potřebuje `packages/protocol`; zbytečné rebuildy při změně webu nejsou potřeba. |
| Region Railway `europe-west4-drams3a` (Amsterdam) | Nejnižší latence pro uživatele v Česku. |
| Tajemství a adresy nasazení jen v Railway / Vercelu, v IaC `preserve()` | Repozitář je veřejný (PRD 5). |
| Backend s `RAILWAY_ENVIRONMENT_ID` odmítne start bez `SESSION_TOKEN_SECRET` a `ALLOWED_ORIGINS`; web s `VERCEL_ENV` bez `WEB_ACCESS_PASSWORD` vrací 503 | Nasazení nesmí být omylem otevřené, ani v režimu mock (PRD 5). |
| Vercel: Root Directory `apps/web`, `vercel.json` instaluje a builduje z kořene, `engines.node: 22.x` | Výchozí Node.js na Vercelu je novější než 22 a kořenové `engines` s `engine-strict` by instalaci shodily. |

## 6. 12. 2026 — Fáze 1: simulátor

| Rozhodnutí | Důvod |
| --- | --- |
| Klient protokolu jako samostatný balíček `packages/client` | Stejný kód používá simulátor i integrační test; firmware ho jen napodobí v C++. |
| Adresu backendu dostává prohlížeč za běhu z `/api/token` (`BACKEND_WS_URL`), ne přes `NEXT_PUBLIC_*` | Jedna proměnná na serveru, změna bez nového buildu. |
| `/api/token` s tajemstvím vydává tokeny jen při nastaveném `WEB_ACCESS_PASSWORD` (HTTP Basic Auth na celý web v `proxy.ts`) | Jinak by si token mohl vzít kdokoli a backend by byl veřejný placený endpoint (PRD 5). Jeden správce, žádná databáze uživatelů. |
| Mikrofon se otevírá jen na dobu promluvy | Do cloudu jde audio až po aktivaci; prohlížeč ukazuje aktivní mikrofon jen tehdy (PRD 5). |
| Konec promluvy po simulovaném wake-up slovu / tlačítku zařízení: ticho ~1 s podle hlasitosti; push-to-talk končí ručně | PRD 3.3. Jednoduchý prah hlasitosti, ne VAD model. |
| Lokální zvuky v simulátoru syntetizované v kódu | Bez licenčních otázek; skutečné zvuky do `assets/sounds/` později. |
| E2E test v Chromiu s falešným mikrofonem (`@playwright/test` 1.65.2), samostatný job v CI | Ověří celou cestu UI → backend bez mikrofonu a bez API klíčů (podmínka fáze 1). |

## 6. 12. 2026 — Fáze 0: stack a protokol

| Rozhodnutí | Důvod |
| --- | --- |
| Monorepo na **npm workspaces** (bez pnpm, Turborepa, Nx) | Součást Node.js, nejjednodušší a vratné; Vercel i Railway ho umí. |
| **Node.js 22 LTS**, verze všech balíčků přesně připnuté (`save-exact`, `package-lock.json`) | AGENTS.md: připnuté verze. |
| **TypeScript 6.0.3**, ne 7.x | typescript-eslint 8.74 podporuje TypeScript < 6.1. |
| **ESLint 10** + typescript-eslint (type-aware), Prettier, **Vitest 5** | ESLint 9 už není podporovaný. eslint-plugin-react ESLint 10 nepodporuje, proto ho nepoužíváme (pro web jen `@next/eslint-plugin-next` a `react-hooks`). |
| Validace zpráv přes **zod 4**; z něj generované JSON Schema (`packages/protocol/schema/`) | Jeden zdroj pravdy pro TS; firmware v C++ dostane strojově čitelnou specifikaci a fixtures místo sdíleného kódu. |
| Audio rámce bez hlavičky, PCM s16le mono 16 kHz v obou směrech | Nejjednodušší pro ESP32. Příslušnost rámců k výměně plyne z pořadí na jednom TCP spojení. |
| Invariant: na každé `audio_start` právě jedno `response_end` | Klient (i firmware) se vždy spolehlivě vrátí do čekání. |
| Token `gp1` = HMAC-SHA256 přes Web Crypto, sdílené `SESSION_TOKEN_SECRET` mezi webem a backendem | Krátkodobé přístupové údaje pro prohlížeč bez databáze (PRD 5). Tokeny zařízení až ve fázi 4. |
| Bez tajemství jen mock; `AI_MODE=live` bez `SESSION_TOKEN_SECRET` nenastartuje | PRD 5: žádný veřejný anonymní placený AI endpoint. |
| Backend bez frameworku: `node:http` + `ws` | Dva endpointy (`/healthz`, `/ws`), framework by nic nepřinesl. |
| Kontext konverzace, rate limit a denní limit jen v paměti procesu (denní limit podle data v UTC) | PRD: žádná databáze jen kvůli konverzaci. Restart backendu je vynuluje; pro jednu hračku stačí. |

## 6. 12. 2026 — Kontrola zadání proti dokumentaci

### Rozhodnutí

| Rozhodnutí | Důvod |
| --- | --- |
| Stavy zařízení signalizovat zvukem, ne LED | Deska nemá uživatelskou RGB LED. Richard: LED není důležitá. |
| Lokálně běží jen wake-up slovo | Každý další český příkaz je samostatný model; ESP-SR češtinu neumí. |
| Příkazy („pískej“) rozpoznává backend z přepisu a posílá pokyn `play_local_sound` | Žádný další model na čipu, rychlá reakce, bez TTS. |
| Zastavení přehrávání tlačítkem | Hlasové „stop“ potřebuje funkční AEC. |
| Bez sítě po wake-up slovu náhodné písknutí | Nepotřebuje příkazový model. |
| Wake-up model: microWakeWord, pracovní fráze „Hej morče“ | Jde trénovat na syntetických českých vzorcích; „Morče“ je krátké. |
| Backend na Railway | WebSocket spojení bez limitu délky; Vercel je ukončuje s maximální délkou běhu funkce. |
| Commit vždy do `main`, bez PR | Jeden vývojář, rychlost. |

### Ověřená fakta

**Deska M5Stack Atom VoiceS3R (C126-ECHO)**

- ESP32-S3-PICO-1-N8R8, 8 MB flash, 8 MB PSRAM (octal), Wi-Fi 2,4 GHz.
- Kodek ES8311 (mono), MEMS mikrofon SNR 65 dB, zesilovač NS4150B, reproduktor 1 W / 8 Ω.
- Bez RGB LED (předchůdce Atom Echo měl jednu). Uvnitř je jen zelená LED pro režim stahování.
- Pin mapa: I2C SDA G45, SCL G0; I2S MCLK G11, BCLK G17, WS G3, DIN G4, DOUT G48; zesilovač G18; tlačítko G41; IR G47; port G1/G2.
- Rozměry 24 × 24 × 16,8 mm, 9,3 g. Odběr proudu výrobce neuvádí.
- Cena: 14,50 USD u výrobce, zhruba 16 € v EU.
- Zdroj: https://docs.m5stack.com/en/core/Atom_VoiceS3R

**XiaoZhi**

- Má hotovou konfiguraci této desky (`m5stack/atom-echos3r`): 24 kHz vstup i výstup, zapnutý referenční vstup pro AEC, LED pin nepřipojený.
- Výrobce nabízí hotový firmware XiaoZhi přes M5Burner; vhodné jako první test hardwaru.
- Licence uváděná jako MIT. **Před převzetím kódu ověřit přímo v repozitáři.**
- Zdroj: https://github.com/78/xiaozhi-esp32

**Rozpoznávání řeči na čipu**

- ESP-SR MultiNet: jen čínština a angličtina. Vlastní WakeNet: zakázkové trénování u Espressifu (řádově 20 000 nahrávek).
- ESP-SR AFE podporuje jeden mikrofon plus referenční kanál pro AEC, vstup 16 kHz.
- microWakeWord: běží na ESP32-S3 s PSRAM, existují komunitní notebooky pro trénování v jazycích, které pokrývá Piper TTS. Primárně komponenta ESPHome; port do čistého ESP-IDF je vlastní práce.
- **Neověřeno:** kvalita českého modelu, dostupnost a kvalita českých hlasů Piper pro generování vzorků.

**Hosting**

- Railway: WebSocket spojení jsou podle dokumentace vyňatá z timeoutů. Uživatelé přesto hlásí občasné výpadky, proto ping a reconnect.
- Vercel: WebSockety ve Functions podporuje, spojení končí při dosažení maximální délky běhu funkce.
- Zdroje: https://docs.railway.com/guides/sse-vs-websockets, https://vercel.com/docs/functions/websockets

**Wokwi**

- Simuluje ESP32-S3 a Wi-Fi. Pro audio této desky nepoužitelné jako důkaz funkčnosti.

### Otevřené

- Vlastní firmware, nebo fork XiaoZhi s vlastním backendem (rozhodnout po zkoušce na desce).
- Heslo hotspotu na štítku, nebo BLE provisioning.
- Poskytovatel STT / LLM / TTS a český hlas.
- Má repozitář zůstat veřejný?
