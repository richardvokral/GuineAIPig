# PRD — AI veverka 🐿️ (dřív AI morče)

**Verze:** 0.3 | **Datum:** 22. 12. 2026  
**Stav:** Zadání pro MVP a postupný vývoj s Codexem / Claude Code.  
**Změny:** viz [oddíl 9](#9-změny-proti-starším-verzím). Podklady k ověření hardwaru a knihoven jsou v `docs/DECISIONS.md`.

## 1. Vize a cíle

> **Změna zvířete (Richard, 22. 12. 2026):** hračka nebude morče, ale **veverka**, a dostane ji
> dospělý člověk. Zbytek dokumentu i kód zatím mluví o morčeti; „morče“ v něm znamená tuto
> hračku. Osobnosti, zvuky, oslovení a wake-up slovo se předělají v samostatném kroku
> (oddíl 3.7). Název repozitáře a identifikátory v kódu (`guineapig`) zůstávají.

Postavit cenově dostupného interaktivního plyšáka ve tvaru morčete. Hračka reaguje na české wake-up slovo, vede českou konverzaci vlastním hlasem s osobností morčete a vydává autentické morčecí zvuky. Základní reakce (písknutí po oslovení) funguje i bez internetu.

- Základní cíl: elektronika kolem 500 Kč; plyšák a napájení mohou rozpočet navýšit. API a hosting jsou samostatné provozní náklady. Samotný modul stojí v EU zhruba 16 € (asi 400 Kč), rezerva je tedy malá.
- První verze pro domácí použití, jedno zařízení, jeden správce; bez komercializace.
- Většinu vývoje provést v cloudu pomocí AI coding agentů. **Hardware objednat hned**, ne až před fází 4: hlavní rizika (akustika v plyši, AEC, české wake word, powerbanka) jdou ověřit jen na desce.
- První smysluplný výsledek: virtuální morče otevřené v prohlížeči, se kterým lze skutečně mluvit.

## 2. Rozhodnutí a jejich důvody

| Oblast | Rozhodnutí / výchozí návrh | Proč |
| --- | --- | --- |
| Hardware | **M5Stack Atom VoiceS3R**, C126-ECHO (dříve Atom EchoS3R) | Malý, relativně levný modul: ESP32-S3-PICO-1-N8R8, 8 MB flash, 8 MB PSRAM, kodek ES8311, MEMS mikrofon, zesilovač NS4150B s reproduktorem 1 W, tlačítko, Wi-Fi jen 2,4 GHz. Není třeba sestavovat vlastní audio elektroniku. |
| Signalizace stavu | **Zvukem, ne LED.** Deska nemá uživatelskou RGB LED. | Ověřeno v dokumentaci výrobce. Externí LED na portu HY2.0-4P (G1/G2) je možná, ale není součástí MVP. |
| Konstrukce | Elektronika uvnitř plyšového morčete, přístup k USB a možnost vyjmutí | Jednoduchá integrace bez vývoje vlastního krytu; snadný servis a aktualizace. |
| Napájení | USB-C / 5 V, běžná kompaktní powerbanka (předběžně 5 000 mAh) | Neřešit vlastní nabíjecí elektroniku a Li-ion baterii. Ověřit automatické vypínání powerbanky při malém odběru a reálnou výdrž; výrobce odběr neuvádí. |
| Firmware | **ESP-IDF / C++**. Výchozí bod: konfigurace desky a ovladač ES8311 z XiaoZhi (`m5stack/atom-echos3r`). | XiaoZhi tuto desku oficiálně podporuje včetně referenčního vstupu pro AEC, takže obousměrné audio je ověřená cesta. Zda forknout celé XiaoZhi, nebo převzít jen audio vrstvu, je otevřená otázka (oddíl 8). |
| Audio | Cílově full-duplex + potlačení ozvěny (AEC), pro první MVP postačí half-duplex | Přirozená konverzace a možnost přerušit odpověď. Kvalitu AEC nelze potvrdit bez fyzického zařízení v plyšáku. |
| Aktivace | Tlačítko jako spolehlivý základ, následně lokální wake-up slovo | Bez nutnosti nonstop posílat mikrofon do cloudu; tlačítko usnadní debugging a zůstane jako záloha. |
| Lokální rozpoznávání | **Jen wake-up slovo.** Žádné lokální české příkazy v MVP. | ESP-SR MultiNet umí jen čínštinu a angličtinu. Každý český příkaz by byl další samostatně trénovaný model; krátká slova jako „stop“ se detekují špatně. |
| Příkazy („pískej“ apod.) | Rozpozná je **backend z přepisu** a pošle zařízení pokyn přehrát lokální zvuk | Zvuky zůstávají ve flash, reakce je rychlá a nestojí TTS. Žádný další model na čipu. |
| Zastavení | **Tlačítkem.** Hlasové „stop“ až s funkčním AEC (fáze 5). | Tlačítko funguje vždy a hned; hlasové přerušení během přehrávání vyžaduje AEC. |
| Offline chování | Po wake-up slovu bez sítě morče přehraje náhodný lokální zvuk | Působí živě i bez internetu a nepotřebuje příkazový model. |
| Wi-Fi | Konfigurační portál v režimu vlastního hotspotu; uložené sítě v NVS | Žádná natvrdo zapsaná SSID ani hesla; přenos mezi domácnostmi bez přehrávání firmwaru. |
| Backend | Node.js / TypeScript na **Railway**, websocket server | Dlouhodobá obousměrná spojení a streamované audio. Vercel už WebSockety umí, ale spojení končí s maximální délkou běhu funkce; Railway je podle dokumentace nechává otevřená neomezeně. Ping a reconnect jsou přesto povinné od fáze 1. |
| Web | Next.js / TypeScript na Vercelu | Známý stack, snadné preview deploymenty a administrace. |
| Databáze | Neon Postgres pro trvalou konfiguraci (potvrzená verze firmwaru, oddíl 3.6; nastavení hraček, oddíl 3.4) | Známý stack. Bez databáze backend funguje dál, jen potvrzení verze nepřežije restart; žádná databáze jen pro samotnou konverzaci. |
| Vývoj | GitHub monorepo `richardvokral/GuineAIPig`, cloudové AI agenty, GitHub Actions. **Commit vždy přímo do `main`.** | Jediný zdroj pravdy, opakovatelné buildy a automatické testy bez lokální instalace a hardwaru. Repozitář je veřejný, proto v něm nesmí být žádné klíče, hesla ani soukromé nahrávky. |
| Simulace | Primárně virtuální morče v prohlížeči; Wokwi volitelně | Wokwi umí část ESP32-S3 a síťovou logiku, ale nesimuluje jeho I2S audio. Webový simulátor umožní testovat skutečnou konverzaci přes mikrofon a reproduktor počítače. |

Výše uvedené volby jsou výchozí, nikoliv požadavek na kompletní implementaci hned. Konkrétní modely hlasových API a konečné nastavení audia zatím nejsou vybrané.

### Ověřené zapojení desky

| Funkce | GPIO |
| --- | --- |
| ES8311 I2C | SDA G45, SCL G0 |
| ES8311 I2S | MCLK G11, BCLK G17, WS G3, DIN G4, DOUT G48 |
| Zapnutí zesilovače NS4150B | G18 |
| Tlačítko | G41 |
| IR vysílač | G47 |
| Port HY2.0-4P | G1, G2, 5 V, GND |

XiaoZhi provozuje desku na 24 kHz pro vstup i výstup. Před psaním firmwaru pin mapu znovu porovnat s aktuální dokumentací výrobce.

## 3. Funkční požadavky

### 3.1 Virtuální morče — první cloudové MVP

- Webová stránka zobrazující morče a jeho stav: vypnuto / čeká / poslouchá / zpracovává / mluví / offline / chyba.
- Tlačítko pro zahájení nahrávání a ukončení promluvy (push-to-talk).
- Skutečný mikrofon a reproduktor prostřednictvím prohlížeče (HTTPS, souhlas uživatele).
- Po promluvě zpracování řeči, vytvoření odpovědi a její přehrání v češtině.
- Zobrazení přepisu, odpovědi, latence a technického logu komunikace.
- Simulace wake-up slova, tlačítka, ztráty spojení, opětovného připojení a pokynu k přehrání lokálního zvuku.
- Možnost místo mikrofonu použít testovací WAV soubory.
- Tlačítko pro zastavení přehrávání. Později automatické přerušení řečí (barge-in).

**Důležité:** Webový simulátor využívá stejný protokol jako budoucí zařízení, ale není emulátorem ESP32. Simulované rozpoznání wake-up slova není dokladem funkčního modelu na Atomu.

### 3.2 Online konverzace

- Česká řeč → STT → LLM → TTS → audio do hračky.
- LLM má konfigurovatelnou osobnost, stručné odpovědi a přirozenou češtinu.
- **Osobnosti** (Richard 23. 12. 2026): výchozí veverka se raduje, že se Secret Santa povedl, zeptá se, kdo si ji vylosoval a jestli pro ni bude mít dost oříšků, a vyzve ke změně osobnosti. Podle jména se pak změní na veverku pro konkrétního člověka. Společný základ: mají rády oříšky, jsou pozitivní, mají jemný smysl pro humor, působí jako milý společník, ne jako univerzální asistent, a vědí, jak ovládat rádio a hlasitost. Osobnosti se upravují v administraci; texty o skutečných lidech jsou jen v databázi, nikdy v repozitáři.
- **Obsahová pravidla jsou součástí požadavků na LLM**, ne až ladění osobnosti, a v administraci je změnit nejde. S dítětem: odpovědi vhodné pro dítě, žádná nevhodná témata. S dospělým: historie, detektivky a podobná témata věcně ano; žádný sexuální nebo nenávistný obsah, návody k ublížení, rady ke změně léků ani vymyšlené aktuální informace. Vždy žádné vyzvídání osobních údajů.
- **Příkazy rozpoznává backend z přepisu.** Na „pískej“ a podobné pokyny pošle zařízení zprávu k přehrání lokálního zvuku místo TTS odpovědi.
- Krátkodobý kontext více po sobě jdoucích výměn.
- Modely a poskytovatele zapouzdřit za rozhraními, aby je bylo možné vyměnit. První verzi implementovat pouze s jedním poskytovatelem, případně mock režimem.
- Pro MVP stačí odeslání celé krátké promluvy; poté přejít na průběžný streaming vstupu a výstupu.
- Volitelně později prověřit realtime speech-to-speech API jako jednodušší nebo rychlejší alternativu.
- Při selhání serveru hračka oznámí chybu lokálním zvukem a zůstane použitelná offline.

### 3.3 Lokální hlasové funkce

- **Jediný lokální model je wake-up slovo.** „Ahoj morče“ (Richardova volba 6. 12. 2026, dřív pracovně „Hej morče“); samotné „Morče“ je na spolehlivou detekci krátké. Finální volba podle měření.
- Po wake-up slovu zařízení nahrává promluvu a posílá ji na backend.
- **Konec promluvy:** ticho delší než zhruba 1 s, plus tvrdý limit délky nahrávky. Později lze detekci přesunout na server při streamování.
- **Bez sítě:** po wake-up slovu přehrát náhodný morčecí zvuk z flash. Žádný příkazový model.
- **Zastavení přehrávání tlačítkem.** Hlasové „stop“ až ve fázi 5 a jen pokud bude fungovat AEC.
- Wake-up model: **microWakeWord** natrénovaný na českých vzorcích generovaných přes Piper TTS a doplněných vlastními nahrávkami. Trénování a vyhodnocení může běžet v cloudu.
- microWakeWord je primárně komponenta ESPHome. Pro čisté ESP-IDF počítat s portováním (TensorFlow Lite Micro a zpracování audio příznaků).
- ESP-SR pro češtinu nepoužívat: MultiNet má jen čínštinu a angličtinu, vlastní WakeNet znamená zakázkové trénování u Espressifu.
- Zabránit tomu, aby wake-up slovo spustil vlastní přehrávaný zvuk (do zprovoznění AEC detekci během přehrávání vypnout).
- Zvukové soubory verzovat; používat vlastní nebo licenčně použitelné nahrávky.
- Tlačítko zůstává funkční i bez modelu. Wake-up slovo je milník po prvním cloudovém MVP.

### 3.4 Wi-Fi a správa zařízení

- Při prvním spuštění nebo po vyvolání nastavení vytvořit dočasný konfigurační hotspot, zabezpečený individuálním heslem; po dokončení ho vypnout.
- Zařízení nemá displej: heslo hotspotu musí být na štítku nebo v dokumentaci k danému kusu. Alternativou je BLE provisioning (oddíl 8).
- Uživatel telefonem otevře portál, vybere 2,4GHz Wi-Fi síť a zadá heslo.
- Uložit konfiguraci pouze v zařízení (NVS), nikoliv na backend. Podporovat více uložených sítí (cílově až 10).
- Automatické připojování k dostupným uloženým sítím; reconnect s prodlužující se prodlevou.
- Při nenalezení známých sítí umožnit ruční vyvolání portálu; delší stisk tlačítka pro režim nastavení.
- **Stavy signalizovat krátkými zvuky** (poslouchám, režim nastavení, offline, chyba). Deska nemá LED.
- Webová administrace: stav online/offline, poslední spojení, testovací logy, osobnost, hlas, hlasitost a verze firmwaru (postupně).
- **Sledování rychlosti odpovědí** (hotovo): časy jednotlivých fází se ukládají do databáze bez
  přepisů a administrace je porovnává podle hračky, modelů a hlasu.
- **Nastavení každé hračky zvlášť** (počítat asi s pěti kusy). Hračku určuje identifikátor z MAC
  adresy čipu, který posílá při každém připojení; v administraci jde pojmenovat.
  - Bez nového firmwaru (hotovo): název, jméno, osobnost, hlas, tempo řeči, výchozí rádio,
    modely pro přepis, odpověď a hlas, zrychlený režim a přemýšlení modelu. Společné všem
    hračkám: texty osobností, slova pro jejich přepnutí, délka odpovědi, společný základ, denní
    a minutový limit výměn. Platí od další věty.
  - S novým firmwarem (další krok, zatím neschválený): hlasitost, citlivost mikrofonu, délka
    ticha, wake-up slovo a verze firmwaru pro jednotlivou hračku. Dnes jdou tyto hodnoty měnit
    na stránce nastavení v hračce a hlasitost i hlasem.
- Aktualizace firmwaru na dálku: oddíl 3.6. Neměnit síťová hesla přes backend.
- Ukazatel stavu baterie pouze simulovaný, dokud není k dispozici reálná měřitelná telemetrie; běžná USB powerbanka nemusí stav zpřístupňovat.

### 3.5 Internetové rádio

- Na větu jako „Pusť rádio Beat“ hračka začne hrát internetové rádio. Příkaz rozpozná backend
  z přepisu (stejně jako „pískej“), bez LLM a TTS.
- **Zvuk neteče přes backend.** Backend pošle jen adresu streamu a zařízení si ho stahuje samo.
  Důvod: funkce na Vercelu běží nejvýš 5 minut a pravidla Vercelu proxy provoz zakazují.
- Seznam stanic je na backendu, takže se mění bez nového firmwaru. Jen veřejné streamy s HTTPS,
  které stanice samy vysílají. Bez názvu stanice hraje výchozí; neznámou stanici hračka odmítne
  a řekne, co umí.
- **Rádio vypíná tlačítko.** Během hraní hračka neposlouchá (není AEC), hlasové „stop“ ani
  „hlasitost“ proto nefungují.
- Výpadek streamu: zařízení zkusí spojení obnovit, potom se ozve signálem chyby a vrátí se do
  čekání. Výpadek backendu hrající rádio neruší.
- Simulátor umí totéž v prohlížeči. Klient, který rádio neumí, ho nikdy nedostane.
- Mimo rozsah: hudba na přání (Spotify, YouTube a podobné), vlastní MP3, editor stanic.

### 3.6 Aktualizace firmwaru na dálku (OTA)

1. Zvýšení verze firmwaru v `main` vydá po zelených testech novou verzi na GitHubu (Releases).
2. Administrace ukáže novou verzi. **Nic se nenainstaluje, dokud ji Richard nepotvrdí.**
3. Zařízení se o potvrzené verzi dozví při nejbližším připojení k backendu. Připojí se při
   každém použití, jinak aspoň jednou denně.
4. Stáhne ji přímo z GitHubu, jen když nic nedělá. Použití hračky stahování přeruší.
5. Po restartu se verze potvrdí, až když se zařízení spojí s backendem. Když spadne nebo se
   nespojí, vrátí se předchozí verze a administrace to ukáže.

- Potvrzení jde zrušit a jde potvrdit i starší vydanou verzi.
- Paměť desky má dvě místa pro firmware. Přechod na ně vyžaduje **jedno poslední nahrání přes
  USB**; uložené nastavení zůstane.
- Potvrzená verze je trvalé nastavení: ukládá se do Neon Postgres (oddíl 2).
- Firmware se stahuje přes HTTPS z veřejného repozitáře a neobsahuje žádná tajemství. Vlastní
  podpis zatím ne: kdo může zapisovat do repozitáře, mohl by i podepisovat.

### 3.7 Veverka místo morčete (další krok)

- Osobnosti: nové texty pro veverku a dospělého příjemce. Pravidla bezpečnosti zůstávají.
- Lokální zvuky: veverčí místo morčecích.
- Wake-up slovo: „Ahoj morče“ se na veverku nehodí. Hned jde použít záložní „Ahoj“
  (`wake_word=ahoj`), nové slovo znamená nové trénování.
- Názvy, které uživatel vidí: hotspot `Morce-XXXX`, adresa `morce.local`, texty webu a stránky
  nastavení.

## 4. Technická architektura

```text
Virtuální morče (web) ──┐
                        ├── WSS ── Backend (Railway) ── STT / LLM / TTS
Fyzické morče (ESP32) ──┘                    │
    │                                        └── Neon (později)
    ├── mikrofon / reproduktor
    └── lokálně: wake-up slovo a zvuky ve flash

Admin + simulátor (Next.js / Vercel) ── HTTPS ── Backend
```

Doporučená struktura repozitáře:

```text
/
├── PRD.md
├── AGENTS.md                # instrukce pro AI coding agenty
├── CLAUDE.md                # odkaz na AGENTS.md
├── apps/
│   ├── backend/             # Node.js, TypeScript, HTTP + WebSocket
│   └── web/                 # Next.js; /simulator a /admin
├── firmware/                # ESP-IDF, C++, konfigurace cílové desky
├── packages/protocol/       # specifikace zpráv, typy a testovací fixtures
├── assets/sounds/           # zdrojové zvuky a licence
├── tests/                   # integrační testy, WAV fixtures
├── docs/                    # STATUS.md, DECISIONS.md, návod k nasazení a flashování
└── .github/workflows/       # lint, build, test, firmware CI
```

**Komunikace – návrh v1:** WebSocket přes TLS; JSON pro řídicí události (např. `hello`, `audio_start`, `audio_end`, `transcript`, `response_start`, `response_end`, `play_local_sound`, `cancel`, `ping`, `pong`, `error`), binární zprávy pro audio. Každá konverzační výměna má ID; protokol má číslo verze. Výchozí formát na rozhraní: PCM signed 16-bit little-endian, mono, 16 kHz; případný převod vzorkování na straně klienta/backendu (kodek na desce poběží pravděpodobně na 24 kHz). Zdokumentovat pořadí zpráv, limity, přerušení a timeouty před implementací obou klientů. Sdílet specifikaci a testovací data, nikoli nutně stejný zdrojový kód mezi TS a C++.

**Udržení spojení:** aplikační ping v pravidelném intervalu a automatický reconnect s prodlužující se prodlevou od fáze 1. Nespoléhat na to, že hosting udrží spojení bez výpadku.

**Stavový automat:** čekání → aktivace → poslech → zpracování → přehrávání → čekání. Offline připojení je samostatný stav dostupnosti sítě. Přerušení/odpojení ukončí aktuální výměnu a bezpečně vrátí klienta do čekání. Později může poslech probíhat současně s přehráváním.

**Full-duplex:** použít společnou vzorkovací frekvenci pro vstup a výstup kodeku; AEC musí dostat časově sladěnou kopii skutečně přehrávaného PCM jako referenci. Konfigurace XiaoZhi pro tuto desku referenční vstup používá, což je dobrý výchozí bod, ne záruka. Nezakládat MVP na tom, že AEC bude bez další práce fungovat na sériovém modulu s jedním mikrofonem. Ověřit na fyzickém Atomu uvnitř plyšáka.

## 5. Bezpečnost, náklady a kvalita

- Mikrofon může lokálně naslouchat wake wordu, ale do cloudu odesílat audio až po aktivaci; možnost ukončit poslech tlačítkem. Aktivní mikrofon signalizovat zvukem na zařízení a v UI simulátoru.
- Klíče AI API pouze na backendu, žádné dlouhodobé klíče v prohlížeči ani repozitáři. Autentizace jednotlivých zařízení a správce, žádný veřejný anonymní placený AI endpoint. Krátkodobé přístupové údaje pro prohlížeč.
- **Repozitář je veřejný:** žádná tajemství, žádné soukromé hlasové nahrávky, žádné reálné adresy nasazení s otevřeným přístupem.
- Neukládat hesla Wi-Fi na server, nelogovat tokeny, běžné audio ani přepisy trvale ve výchozím nastavení.
- Rozumné limity délky nahrávky a odpovědi, timeouty, rate limiting, omezení denní spotřeby a přehled latence / nákladů.
- Cíl první verze: stabilně dokončit krátkou českou konverzaci; orientačně usilovat o první audio do 3 sekund od konce promluvy. Měřit a optimalizovat až podle reality.
- Fyzické provedení: vyjímatelná elektronika, volný průchod zvuku k mikrofonu a od reproduktoru, nepřehřívající se napájení a možnost nabíjení mimo plyšáka. Domácí prototyp, nikoli certifikovaná dětská hračka.

## 6. Roadmapa — nejdříve cloud, hardware souběžně

| Fáze | Výstup | Podmínka dokončení |
| --- | --- | --- |
| **0 — Bootstrap** | Monorepo, AGENTS.md, dokumentace protokolu, mock backend, CI, ukázkové `.env.example`. Objednat hardware. | CI projde bez API klíčů a bez hardwaru. |
| **1 — Virtuální morče** | Railway backend + Vercel web, simulátor, česká AI konverzace, log a tlačítka, ping a reconnect | Na HTTPS preview lze promluvit, slyšet odpověď a ukončit ji. Mock integrační test funguje v CI i bez mikrofonu. |
| **2 — Odolnost a offline logika** | Stavový automat, simulované wake-up slovo, rozpoznání příkazů na backendu, WAV fixtures, lokální zvuky, základní nastavení a limity | „Pískej“ online vrátí pokyn k přehrání lokálního zvuku. V offline simulaci wake-up slovo přehraje lokální soubor bez sítě; výpadek serveru nezablokuje klienta. Simulované události jasně označit. |
| **3 — Firmware v cloudu (úzký rozsah)** | ESP-IDF target pro Atom, implementace protokolu a stavového automatu s hostovými testy, oddělené adaptéry audia/sítě/úložiště | GitHub Actions zkompiluje firmware pro ESP32-S3 a uloží flashovatelné artefakty; hostové testy projdou. Audio ovladače a Wi-Fi portál neladit naslepo. Žádné tvrzení, že firmware byl spuštěn na desce. |
| **4 — První fyzické oživení** | Nejdřív nahrát hotový firmware XiaoZhi přes M5Burner a ověřit mikrofon, reproduktor a AEC na stole i v plyšákovi. Poté vlastní firmware: USB flash, sériový log, Wi-Fi provisioning, tlačítko, nahrávání a přehrávání. | Skutečný Atom se připojí k backendu a vede konverzaci; žádné SSID ani heslo není v kódu. Rozhodnuto, zda pokračovat vlastním firmwarem, nebo forkem XiaoZhi. |
| **5 — Samostatná hračka** | České wake-up slovo (microWakeWord), offline písknutí, full-duplex/AEC, vložení do plyšáka, test powerbanky a spotřeby | Wake-up slovo funguje na zařízení bez internetu; změřit spolehlivost a falešná spuštění, ověřit, zda funguje přerušení řečí, a výdrž. |

Fáze 2 a 3 mohou navazovat průběžně. Fáze 4 může začít kdykoli po doručení desky, i když fáze 2–3 nejsou hotové. Wokwi využít jen tam, kde přinese konkrétní hodnotu (síť, GPIO, logika), nikoliv jako podmínku vývoje. Na reálném PC zatím není nutné instalovat toolchain ani VS Code; interaktivní webový simulátor lze otevřít v běžném prohlížeči.

## 7. Zadání a pravidla pro AI coding agenty

Závazná pravidla jsou v `AGENTS.md`. Shrnutí:

- Tento PRD je zdroj požadavků. Neimplementovat všechny fáze najednou: začít fází 0 a následně 1.
- Udržovat `docs/STATUS.md` s tím, co je hotové, co je pouze mock/simulace, co bylo skutečně otestováno a co je blokováno hardwarem. Aktualizovat po každém pracovním bloku.
- **Vývoj po malých commitech přímo do `main`**, bez feature větví a bez PR. Každá změna má projít příslušným buildem, typovou kontrolou a testy. Verze závislostí a ESP-IDF připnout.
- Cloudové testy musí umět běžet bez placených API a bez fyzického mikrofonu. Pokrýt i neplatné zprávy, timeout, překročení limitu, zrušení odpovědi a opětovné připojení. Skutečné AI volání zkusit až v autorizovaném prostředí s klíčem, omezenou spotřebou a zřetelně odděleným mock/test režimem.
- Kontrolovat oficiální dokumentaci a licence převzatého kódu, zejména XiaoZhi, audio ovladačů a modelů.
- Při nejasnostech volit nejjednodušší vratné řešení. Zásadní změny stacku nebo vznik významných nákladů předem probrat s Richardem. Rozhodnutí zapisovat do `docs/DECISIONS.md`.

## 8. Otevřené otázky / mimo současné MVP

- Finální jméno morčete a wake-up slovo, osobnost, konkrétní český hlas a AI poskytovatel.
- **Vlastní firmware, nebo fork XiaoZhi s vlastním backendem?** Rozhodnout ve fázi 4 po zkoušce na desce. Před převzetím kódu ověřit licenci přímo v repozitáři.
- Spolehlivost českého microWakeWord modelu a pracnost portu do ESP-IDF.
- Heslo hotspotu na štítku, nebo BLE provisioning.
- Definitivní volba hostingu podle reálné dostupnosti, latence a provozních nákladů.
- Reálné akustické chování ES8311 v plyši, AEC a výdrž baterie.
- Má repozitář zůstat veřejný? Verze 0.1 počítala se soukromým.
- Do budoucna: externí stavová LED, hlasové „stop“, další lokální příkazy, persistentní paměť, více zařízení, mobilní aplikace, vlastní PCB, senzory a pohybové motory. Nic z toho nyní neblokuje první prototyp.

**První prompt pro coding agenta:**

> Přečti AGENTS.md, PRD.md a docs/STATUS.md. Implementuj pouze fázi 0, poté připrav návrh a postupně realizuj fázi 1. Vytvoř jednoduché monorepo, popiš verzovaný protokol, přidej mock backend a webový simulátor s push-to-talk. Vše musí být testovatelné v cloudovém vývojovém prostředí a GitHub Actions bez ESP32, lokální instalace a bez povinných API klíčů. Připrav nasazení webu na Vercel a backendu na Railway, ale skutečné nasazení a placené služby využij jen s existující autorizací. Nepředstírej hardware testy ani funkční offline modely. Commituj po malých krocích přímo do main a po každém bloku práce aktualizuj docs/STATUS.md.

## 9. Změny proti starším verzím

### Verze 0.3 (22. 12. 2026)

1. **Veverka místo morčete**, příjemce je dospělý; přechod v oddílu 3.7.
2. **Internetové rádio** (oddíl 3.5).
3. **Aktualizace firmwaru na dálku** potvrzovaná v administraci (oddíl 3.6), dřív „až později“.
4. **Neon Postgres** má první použití: potvrzená verze firmwaru.

### Verze 0.2 (6. 12. 2026)

Verze 0.2 vznikla po kontrole zadání proti online dokumentaci desky, knihoven a hostingu (6. 12. 2026).

1. **LED → zvuk.** Deska nemá uživatelskou LED; stavy se signalizují zvukem. Externí LED odložena.
2. **Lokálně jen wake-up slovo.** Lokální české příkazy „pískej“ a „stop“ vypuštěny z MVP. Příkazy rozpoznává backend z přepisu, zastavení řeší tlačítko, offline reakcí je náhodné písknutí.
3. **Wake-up slovo:** microWakeWord s českými vzorky, pracovní fráze „Hej morče“. ESP-SR pro češtinu vyloučeno.
4. **Konec promluvy:** detekce ticha (~1 s) plus tvrdý limit.
5. **XiaoZhi:** existuje hotová konfigurace pro tuto desku; nově slouží jako výchozí bod a jako první test hardwaru. Fork je otevřená otázka.
6. **Hardware objednat hned;** fáze 3 zúžena na to, co jde ověřit bez desky.
7. **Hosting:** Railway potvrzeno; ping a reconnect povinné od fáze 1.
8. **Protokol:** doplněny zprávy `play_local_sound`, `ping`, `pong`.
9. **Obsahová pravidla** pro LLM doplněna do požadavků.
10. **Workflow:** commit vždy do `main`, bez PR; průběh v `docs/STATUS.md`, rozhodnutí v `docs/DECISIONS.md`.
11. **Repozitář je veřejný** (0.1 uváděla soukromý); doplněna pravidla pro tajemství.
