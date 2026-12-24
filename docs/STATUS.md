# Stav projektu

**Poslední aktualizace:** 24. 12. 2026  
**Aktuální fáze:** 3 — Firmware v cloudu **hotová** (CI build a artefakty). **Fáze 4 začala:** firmware na desce startuje, tlačítko a lokální zvuk fungují. Fáze 2 hotová v simulátoru. **Fáze 1 hotová:** nasazeno na Vercelu, simulátor se skutečným mikrofonem a skutečnou AI (`AI_MODE=live`) funguje (ověřil Richard). Fáze 4+ potřebují desku. **Wake-up slovo „Ahoj morče“:** první model microWakeWord natrénovaný jen na syntetických hlasech, změřený a připravený k testu na PC; skutečnými hlasy ani na desce neověřený.

## Hotovo

- PRD verze 0.2 (`PRD.md`), instrukce pro agenty (`AGENTS.md`, `CLAUDE.md`), `docs/DECISIONS.md`.
- **Fáze 0:**
  - Monorepo na npm workspaces, Node 22, všechny verze připnuté (`package-lock.json`, `save-exact`).
  - Protokol v1: `packages/protocol/PROTOCOL.md` (zprávy, pořadí, invarianty, limity, timeouty,
    chybové kódy, kódy zavření, token, reconnect). Typy a validace (zod), JSON Schema pro firmware,
    fixtures platných i neplatných zpráv a ukázkových konverzací. Pomocné funkce pro audio
    (PCM, WAV, převzorkování) a podepsané tokeny.
  - Mock backend `apps/backend`: HTTP (`/healthz`) + WebSocket (`/ws`), relace podle protokolu,
    mock STT/LLM/TTS, limity (délka promluvy, rate limit, denní limit), timeouty, zrušení,
    ping/pong, kontrola Originu, autentizace tokenem, krátkodobý kontext podle `client.id`.
  - GitHub Actions `.github/workflows/ci.yml`: lint, formát, typová kontrola, testy, build.
  - `.env.example` bez hodnot (backend i web).
- **Fáze 1 (hotovo, nasazeno na Vercelu):**
  - `packages/client`: klient protokolu pro prohlížeč i Node.js (reconnect s backoffem, nový token
    před každým připojením, ping hned po `welcome` a pak periodicky, pong timeout, zrušení výměny,
    zahazování audia zrušené výměny, automatické ukončení na `maxUtteranceMs`).
  - `apps/web` (Next.js 16): `/simulator` s morčetem a stavy (vypnuto / čeká / poslouchá /
    zpracovává / mluví / offline / chyba), push-to-talk (klik nebo mezerník), tlačítko Stop,
    mikrofon přes AudioWorklet s převodem na 16 kHz, odeslání WAV souboru nebo testovacího tónu,
    přehrávání odpovědi, přepis, odpověď, latence, technický log; simulace wake-up slova (konec po
    ~1 s ticha), tlačítka zařízení, výpadku spojení a lokálního zvuku. `/admin` se stavem backendu.
    `/api/token` vydává tokeny na 10 minut. Volitelné heslo na celý web (`WEB_ACCESS_PASSWORD`).
  - Mock integrační test celé cesty `tests/integration` (WAV → klient → backend → audio odpovědi,
    zrušení, reconnect po restartu backendu, neplatný token) a e2e test simulátoru v Chromiu
    s falešným mikrofonem (`apps/web/e2e`). Oba v CI.
  - Příprava nasazení (Vercel nasazený Richardem, Railway nenasazeno): Railway přes `.railway/railway.ts` (služba `backend`,
    region Amsterdam, healthcheck `/healthz`), Vercel přes `apps/web/vercel.json` (Root Directory
    `apps/web`, Node 22). Návod `docs/DEPLOYMENT.md`. Pojistky: backend na Railway nenaběhne bez
    `SESSION_TOKEN_SECRET` a `ALLOWED_ORIGINS`; web na Vercelu bez `WEB_ACCESS_PASSWORD` vrací 503.

- **Fáze 2 (rozpracováno):**
  - Rozpoznání příkazů na backendu z přepisu (`apps/backend/src/commands.ts`): krátké rozkazovací
    věty „pískej / zapískej / kvíkni …“ → `play_local_sound` `squeak`, „vrň / zavrň …“ → `purr`,
    bez volání LLM a TTS. Otázky, zápor a delší věty jdou do LLM.
  - Protokol 1.1.0 (verze protokolu na drátě zůstává 1): seznam lokálních zvuků a pravidla
    příkazů v `PROTOCOL.md` 4.4, fixture `command-squeak.json`. Backend test přehrává všechny
    konverzační fixtures proti mock backendu.
  - Stavový automat zařízení (`packages/protocol/DEVICE.md`, implementace
    `packages/client/src/device.ts`): stavy čeká / aktivace / poslech / zpracování / odpověď /
    lokální reakce, dostupnost sítě, hlídací časovače, chování bez sítě (wake-up slovo → náhodné
    písknutí, tlačítko → signál offline). 7 sdílených scénářů v `fixtures/device/` pro budoucí
    hostové testy firmwaru. Funkce `watchdogMs` dává doby hlídacích časovačů.
  - Lokální zvuky `assets/sounds/` (squeak, squeak_long, purr, listening, error, offline, setup):
    syntetické WAV 16 kHz mono z generátoru `generate.mjs`, licence CC0, `manifest.json`.
    Web je při buildu kopíruje do `public/sounds`.
  - Simulátor řízený automatem: řadič jen hlásí události (UI, klient, mikrofon, přehrávač,
    časovače) a provádí akce. Zvuky se načtou při zapnutí a hrají i bez sítě. Nové ovládání:
    „Vypnout síť“ (SIMULACE morčete bez Wi-Fi), „Příkaz Pískej!“ (jen MOCK, tón 1,4 s, který mock
    STT přepíše jako „Pískej!“), stav automatu v kartě „Zařízení a spojení“. Hlídací časovače
    a pojistka přehrávání (když prohlížeč zvuk nedohraje, morče se nezasekne).

  - Limity a přehled spotřeby: délka promluvy nastavitelná (`MAX_UTTERANCE_MS`), počty výměn
    i v administraci. Backend `GET /status` (protokol 1.2.0, `PROTOCOL.md` 9): dnešní
    výměny podle výsledku, příkazy, chyby podle kódu, sekundy audia, latence posledních 50
    výměn (p50, p90, max), naposledy viděné klienty; bez přepisů. Přístup jen s tokenem `admin`,
    který si web podepíše sám (60 s) stejným `SESSION_TOKEN_SECRET`; WebSocket ho odmítne.
    `/admin` to celé zobrazuje.
  - Nastavení simulátoru v prohlížeči: hlasitost, ticho pro konec promluvy, práh řeči.
  - Úsporný režim spojení (příprava na Vercel, protokol 1.3.0): backend zavře nečinné spojení
    kódem 4005 (`IDLE_DISCONNECT_MS`) a dlouhé spojení mezi výměnami obnoví kódem 4006
    (`MAX_CONNECTION_MS`); na Vercelu ve výchozím stavu 120 s a 200 s, jinde vypnuto. Automat
    zařízení má stav sítě `standby`: aktivace se připojí, signál hraje během připojování
    a poslech začne až po `welcome`; když spojení nepřijde včas, morče je offline. Nový scénář
    `fixtures/device/standby.json`, `/admin` ukazuje nastavení, simulátor stav „standby“.
- **Skutečná AI (připraveno, neověřeno naživo):** `AI_MODE=live` s poskytovateli podle
  proměnných: přepis ElevenLabs `scribe_v3` (výchozí) nebo OpenAI `gpt-transcribe`, odpovědi
  OpenAI `gpt-6-luna` (Responses API, bez ukládání), hlas ElevenLabs `eleven_flash_v2_5`
  (výchozí; bez `TTS_VOICE` dočasný hlas Jessica, který ElevenLabs vypíná 31. 12. 2026)
  nebo OpenAI `gpt-4o-mini-tts`. Modely jdou změnit
  (`*_MODEL`). Systémový prompt s pevnými pravidly (zvlášť pro děti a pro dospělé)
  a osobností z administrace, odpověď bez formátování. Bez
  klíčů backend v režimu live nenastartuje. `/admin` ukazuje použité modely.
- **Konverzace (protokol 1.4.0):** po odpovědi morče bez signálu poslouchá další otázku
  (`trigger: follow_up`); když řeč nezazní do 5 s (v simulátoru nastavení „Čekání na další
  otázku“ 0–10 s, 0 = vypnuto), výměnu zruší (`cancel` s `no_speech`, nic se neplatí)
  a krátce kvíkne. Totéž platí pro poslech po aktivaci, ve kterém nikdo nepromluví.
  Push-to-talk konverzaci nezačíná. Nový scénář `fixtures/device/follow-up.json`, e2e test.
  Firmware: stejný automat a detektor řeči podle hlasitosti v C++ jádře (konec promluvy po
  tichu teď funguje i na desce), Kconfig `GUINEAPIG_FOLLOW_UP_MS`, `GUINEAPIG_SILENCE_MS`,
  `GUINEAPIG_SPEECH_THRESHOLD_PERMILLE`; prahy s mikrofonem Atomu neověřené.
- **Backend na Vercelu (nasazeno, Richard):** `apps/backend/api/ws.js` + `vercel.json`
  (region `fra1`, 300 s, přepisy `/ws`, `/healthz`, `/status`), pojistka podle `VERCEL_ENV`.
  Railway zůstává jako alternativa. Návod `docs/DEPLOYMENT.md` je nově Vercel-first
  s ElevenLabs a OpenAI.

**Podmínka dokončení fáze 2 (PRD 6) je splněná v simulátoru (mock):** „Pískej“ online vrátí
`play_local_sound` a zahraje se lokální zvuk; bez sítě wake-up slovo přehraje lokální zvuk;
výpadek serveru klienta nezablokuje. Simulované události jsou označené. Nastavení osobnosti,
hlasu a hlasitosti zařízení z administrace přijde až se zařízením a skutečnou AI.

- **Fáze 3 (firmware v cloudu):** `firmware/`, ESP-IDF v6.1.1 pro ESP32-S3 (M5Stack Atom
  VoiceS3R, 8 MB flash, 8 MB Octal PSRAM). Jádro v čistém C++17 (`components/guineapig_core`):
  kodek všech zpráv protokolu, stavový automat, klient protokolu (reconnect, ping, 4005/4006)
  a řadič zařízení, port TypeScriptu. Oddělené adaptéry: síť (Wi-Fi, `esp_websocket_client`),
  audio (I2S), úložiště (NVS) – jen kostry, **neladěno, vyžaduje desku**. Hostové testy
  (`firmware/host_tests`, doctest) procházejí všech 9 scénářů automatu a fixtures zpráv.
  CI: job hostových testů a build firmwaru s artefaktem `guineapig-firmware-esp32s3`
  (bootloader, tabulka oddílů, aplikace, sloučený obraz od 0x0, `flash_args`). Návod
  `firmware/README.md`. **Na desce od 10. 12. 2026 běží jen start, tlačítko a lokální zvuk (viz Skutečně otestováno).**

- **Wake-up slovo „Ahoj morče“ (`wakeword/`, předstih fáze 5, jen PC):** model microWakeWord
  (`models/ahoj_morce.tflite`, 62 kB, manifest ve formátu ESPHome v2: práh 0,97, okno 7,
  aréna 45 000 B odhadem). Natrénovaný v cloudu na CPU (45 min) jen ze syntetických vzorků:
  3 české hlasy Piper a 10 hlasů OpenAI (834 placených požadavků TTS), negativa: 34 podobných
  vět, česká řeč FLEURS a hotová data microWakeWord (CC BY-NC 4.0, proto jen nekomerčně).
  `listen.py` poslouchá mikrofon PC a hlásí detekce (Windows, macOS, Linux),
  `evaluate.py` měří chybovost, `check_model.py` kontroluje model v CI (nový job `wakeword`).
  Skripty pro vzorky, data a trénink jsou v repozitáři, data a vzorky ne.

**Podmínka dokončení fáze 3 (PRD 6) je splněná:** GitHub Actions (běh 47663292510, commit
d4e8847) firmware zkompiloval pro ESP32-S3 a uložil artefakt `guineapig-firmware-esp32s3`;
hostové testy prošly. Audio ovladače a Wi-Fi portál nejsou laděné naslepo.

## Jen mock / simulace

- **Režim `mock`** (lokálně, v testech a CI): simulátor to ukazuje žlutým pruhem „MOCK režim“.
  Přepis je jedna z pěti předem daných vět podle délky nahrávky, odpověď je šablona se slovy
  „Tohle je zkušební odpověď“, zvuk je syntetické pískání. Nasazení na Vercelu běží `live`.
- V simulátoru jsou wake-up slovo, tlačítko zařízení, vypnutí sítě a výpadek spojení jen
  simulace (označené „SIMULACE“, v protokolu `simulated: true`). Wake-up slovo je v simulátoru
  dál tlačítko; model „Ahoj morče“ zatím běží jen na PC (`wakeword/listen.py`). Tlačítko „Příkaz Pískej!“ funguje jen s mock STT.
- Lokální zvuky jsou syntetické (napodobují morče, nejsou to nahrávky).
  `welcome.mode` oznamuje klientům, jestli běží `mock` nebo `live`.

## Skutečně otestováno

- **Richard (6. 12. 2026, podle zpráv v chatu): nasazeno na Vercelu (backend i web),
  `AI_MODE=live`, skutečný mikrofon v prohlížeči.** Simulované wake-up slovo, promluva,
  přepis, odpověď a hlas ElevenLabs (výchozí Jessica) fungují; po doplnění funguje i další
  otázka. Podmínka fáze 1 (PRD 6) je tím splněná. Prohlížeč a měření latence nezapsané.
- Automatické testy (lokálně v cloudovém prostředí, 6. 12. 2026): protokol 87, klient 36
  (včetně 9 scénářů automatu), backend 116, web 45, integrace 7, e2e v Chromiu 12 (nově
  konverzace: po odpovědi začne výměna „další otázka“, Stop ji ukončí). Nově úsporný
  režim: backend zavře nečinné spojení (4005) a obnoví dlouhé (4006) až po konci výměny,
  klient se po 4005 připojí až na `connect()`, po 4006 hned; e2e: po 4005 wake-up slovo spojení
  obnoví a výměna proběhne. E2e dříve:
  wake-up slovo online (výměna označená SIMULACE), příkaz „Pískej!“ → lokální zvuk, vypnutá síť
  → wake-up slovo přehraje lokální zvuk, výpadek serveru (každé WebSocket spojení hned spadne)
  → morče reaguje lokálně a nezasekne se, `/admin` ukazuje spotřebu a připojený simulátor,
  nastavení simulátoru přežije reload. Backend testy pokrývají
  (běžná výměna, neplatné zprávy, zprávy před `hello`, `hello` timeout, nepodporovaná verze,
  autentizace, krátká/dlouhá promluva, timeout audia i zpracování, zrušení během zpracování
  i odpovědi, souběžná výměna, chyby STT/LLM/TTS, rate limit, denní limit, ping, idle timeout,
  vypnutí serveru, kontext přes reconnect, Origin).
- **Wake-up model (6. 12. 2026, jen syntetické hlasy, ne zařízení):** `evaluate.py`
  přes pymicro-wakeword na datech mimo trénink: z 72 „Ahoj morče“ od 3 vyhrazených hlasů
  OpenAI se nespustilo 1 (1,4 %), s hlukem 5 dB 2 (2,8 %); z 102 podobných vět spustily
  3 (2× „Malé morče spí“, 1× „Ahoj, můžeš mi pomoct?“); 0 falešných spuštění za 2,45 h
  české řeči. Vestavěný přísnější test microWakeWord (silný hluk, ozvěna, 7,75 h): práh 0,90
  → 9,7 % nespuštěno, 0,26 falešného spuštění za hodinu. `listen.py` ověřený jen na
  simulovaném mikrofonu (syntetické nahrávky místo zvukové karty). Na Atomu nic.
- **Richard (8. 12. 2026, podle zpráv v chatu): `listen.py` na svém notebooku s Windows**
  (vestavěný mikrofon Intel Smart Sound; přes výchozí vstup MME nešel zvuk, po úpravě
  `listen.py` na všechna rozhraní Windows a převzorkování funguje; použitý vstup nezapsaný). Rozpoznávání „Ahoj morče“ jeho hlasem „celkem jde“,
  falešných spuštění minimum s prahem 0,7 (výchozí 0,97). Počty detekcí nezapsané,
  děti nezkoušené.
- Ruční smoke test backendu přes WebSocket z Node.js (mock).
- CI na GitHubu: běhy pro fázi 0 (58850a4) i fázi 1 (be55839) prošly, včetně jobu e2e v Chromiu.
- Konfigurace Railway: `.railway/railway.ts` prochází typovou kontrolou a lokálně se vyhodnotí na
  očekávanou službu. `railway config plan` neběžel (potřebuje účet). Build na Vercelu neběžel.
- Start backendu s `RAILWAY_ENVIRONMENT_ID` lokálně: bez tajemství odmítne start, s tajemstvím
  a originy běží a `/healthz` hlásí `authRequired: true`.
- Simulátor v headless Chromiu s falešným mikrofonem (e2e výše) a snímky obrazovky simulátoru
  i administrace bez chyb v konzoli. Zvuk v headless prohlížeči nikdo neslyšel. **Se skutečným mikrofonem a reproduktorem zatím nikdo nezkoušel.**
- Poskytovatelé AI jen proti falešnému `fetch` (tvar požadavků podle dokumentace, streamované
  PCM přes liché hranice bloků, chyby HTTP, zrušení, celá výměna backendem). Skutečná AI
  běží od 6. 12. 2026 na Vercelu (viz výše, ověřil Richard); OpenAI přepis
  (`gpt-transcribe`) a TTS OpenAI nikdo nezkoušel.
- Lokální `vercel build` backendu (Vercel CLI 68.6.0, bez účtu) prošel; zabalená funkce
  spuštěná lokálně jako `http.Server` obsloužila `/healthz`, `/status` a WebSocket
  `hello` → `welcome` a s `VERCEL_ENV=production` bez tajemství odmítla start. Na skutečném
  Vercelu to pak nasadil Richard a funguje (přepisy cest a WebSocket s Fluid compute).
- Firmware: hostové testy lokálně 62/62 (1985 asercí, včetně konverzace a detektoru ticha;
  dříve 50/50); build ESP-IDF v6.1.1 v Dockeru
  (`espressif/idf:v6.1.1`) pro esp32s3 bez varování překladače, aplikace 1,2 MB (62 % oddílu
  volných), `idf.py merge-bin` vytvořil sloučený obraz. CI (běh 47663292510): hostové testy
  i build firmwaru prošly, artefakt 1,6 MB uložený na 30 dní.
- **Richard (10. 12. 2026, podle výpisů v chatu): firmware z CI běží na Atomu VoiceS3R.**
  esptool 5.7.0 na Windows: čip ESP32-S3-PICO-1 rev. v0.2, 8 MB flash, 8 MB PSRAM, vestavěné
  USB-Serial/JTAG (COM3). Záloha továrního firmwaru (8 MB) a zápis `merged-binary.bin` prošly.
  Tlačítko G41 funguje: log `idle/offline -> reacting/offline (button)` a po ~330 ms
  `playback_done`, z reproduktoru zní zvuk morčete. Reproduktor hraje bez inicializace ES8311,
  jen díky nastavení zbylému z továrního firmwaru: po odpojení a připojení USB už nehraje
  (Richard). Zvuk byl dost potichu. Log od startu
  nezachycený (jen útržek `esp_image`). Wi-Fi, backend a mikrofon nezkoušené.

## Blokováno

| Co | Čím |
| --- | --- |
| Zkouška mikrofonu a AEC | Richard musí zapsat Wi-Fi a token do desky (`docs/FIRST_FLASH.md` oddíl 8) |
| České wake-up slovo na zařízení | Funguje Richardovým hlasem; chybí měření falešných spuštění a dětské hlasy |

## Další krok

1. **Do 31. 12. 2026** vytvořit vlastní hlas ve Voice Design a dát ho do `TTS_VOICE`;
   výchozí hlas Jessica pak přestane fungovat.
2. Wake-up slovo zůstává do příchodu desky jako testovací (Richard, 8. 12. 2026). Na desce
   doladit práh s mikrofonem Atomu (výchozí v manifestu 0,97, Richard na PC používá 0,7);
   případně vlastní nahrávky (jen lokálně) a nový trénink. Simulátor v prohlížeči s modelem
   zatím ne (Richard neschválil).
3. Fáze 4 (s deskou): nahrát artefakt z CI, inicializace kodeku ES8311, ověřit piny,
   tlačítko, mikrofon, reproduktor, Wi-Fi a spojení s backendem; provisioning Wi-Fi.
   Bez desky už další fáze nejde posunout dál (kromě živého testu AI a nasazení).

Deska je u Richarda a firmware na ní běží (10. 12. 2026, postup `docs/FIRST_FLASH.md`).
Inicializace ES8311 je doplněná (`espressif/esp_codec_dev` 1.6.2, hlasitost a zesílení
mikrofonu v Kconfig), **ověřená jen překladem** (ESP-IDF v6.1.1 v Dockeru, 10. 12. 2026).
Richard (10. 12. 2026): s tímto firmwarem hraje reproduktor i po odpojení a připojení USB,
hlasitost lepší, ale pořád malá. Lokální zvuky jsou proto nově normalizované na špičku 0,9
(dřív 0,26–0,68; generátor `assets/sounds/generate.mjs`, platí i pro simulátor); na desce
nevyzkoušeno. Zápis Wi-Fi do NVS z Windows: `docs/FIRST_FLASH.md` oddíl 8 (generátor ověřený
na PC, na desce ne).
Přihlášení zařízení (protokol 1.5.0): token `device` na 366 dní vydává `/admin` → „Nastavení
zařízení“ i s obsahem `nastaveni.csv`; ověřeno testy a lokálně spuštěným webem, na nasazeném
webu a na desce ne.
**Richard (10. 12. 2026, log v chatu): morče je na desce online.** Zápis NVS z Windows,
Wi-Fi, TLS, WebSocket na backend na Vercelu a roční token fungují (`idle/online`, backend
odpovídá). **Mikrofon nefunguje správně:** poslech po tlačítku končí „tichem“ už po 0,5–1,2 s
(má až po 1 s ticha po řeči) a backend vrací `no_speech`. Podezření: data z mikrofonu chodí
dvakrát rychleji, než odpovídá 16 kHz (prokládané kanály?), nebo špatná úroveň. Firmware proto
po každém poslechu loguje počet vzorků, skutečnou rychlost, RMS, špičku a 16 surových vzorků
(`audio: mikrofon: …`).
Diagnostika to potvrdila (Richard, log): ~33 000 vzorků za sekundu místo 16 000, sudé vzorky
mikrofon, liché přehrávaný zvuk (reference kodeku). Firmware bere jen mikrofonní kanál
a zahazuje prvních 150 ms poslechu.
**Richard (10. 12. 2026, log v chatu): povídání na desce funguje.** Tlačítko → poslech →
odpověď hlasem → další otázka bez tlačítka (4 výměny za sebou), mlčení skončí po 5 s kviknutím.
„Povídání je celkem ok.“ Řeč z mikrofonu byla slabá (nejhlasitější blok 29–43 ‰ při prahu
20 ‰, zesílení 24 dB), výchozí zesílení je proto nově 36 dB (nevyzkoušeno).
**Wake-up slovo ve firmwaru** (`components/guineapig_wakeword`, TensorFlow Lite Micro,
výchozí práh 0,70): mikrofon běží v klidu pořád, mimo přehrávání. Ověřeno hostovými testy
na syntetických nahrávkách (65/65: „Ahoj morče“ ano, „Ahoj mami“, ticho a zvuky morčete ne)
a překladem (aplikace 1,5 MB, 51 % oddílu volných). **Na desce nevyzkoušeno.**
**Richard (10. 12. 2026, log v chatu): wake-up slovo na desce funguje („celkem to běhá“).**
V logu 3 detekce „Ahoj morče“ a jedno „skoro“ (p=0,60) s prahem 0,70; po detekci proběhly
konverzace o několika výměnách, se zesílením 36 dB dává řeč bloky 84–271 ‰. Obnova spojení
(4006) uprostřed odpovědi proběhla bez přerušení. Počet pokusů, falešná spuštění a doba
inference nezapsané; děti nezkoušely. Dvakrát šel na backend jen ruch (bloky 23 a 31 ‰)
a morče zahrálo zvuk chyby (`no_speech`). Výchozí práh řeči zůstává 20 ‰ (zvýšení na 40 ‰
Richard odmítl).
**Ladění bez nového firmwaru (10. 12. 2026, na desce nevyzkoušeno):** hlasitost (0–10),
zesílení mikrofonu, práh řeči, práh wake-up slova, ticho a čekání na další otázku se čtou
z NVS (`docs/FIRST_FLASH.md`, oddíl 8), Kconfig dává jen výchozí hodnoty. Hlasový příkaz
„hlasitost 8“ (protokol 1.6.0, `play_local_sound.volume`): backend ho pozná bez LLM, zařízení
hlasitost nastaví a uloží do NVS; simulátor posune svůj posuvník. Po startu jedno kvíknutí,
po prvním připojení k Wi-Fi dvě. Ověřeno testy (hostové 66/66, JS testy) a překladem firmwaru.
Zelená LED desky není připojená k ESP32 (řídí ji pomocný čip), firmware ji rozsvítit nemůže.
**Odpověď po částech a osobnosti (10. 12. 2026, protokol 1.7.0, na desce nevyzkoušeno):**
backend čte odpověď LLM průběžně, první větu pošle do TTS hned a zbytek dosyntetizuje za ní
(`REPLY_STREAMING=false` vrátí původní chování). Zkouška proti skutečnému OpenAI
(`gpt-6-luna`, 3 dotazy): první věta hotová 75–430 ms před koncem celé odpovědi; se
skutečným TTS a na desce neměřeno. Osobnosti: tabulka promptů na backendu (`default`,
`babicka`), přepíná je věta „já jsem babička“, klient si osobnost pamatuje (zařízení v NVS,
klíč `persona`, simulátor v prohlížeči) a posílá ji v `hello`. Signál poslechu po wake-up
slovu existoval už dřív (130 ms); Richard ho neslyšel, pravděpodobně ho spolkl náběh
zesilovače, proto firmware po zapnutí zesilovače nejdřív hraje 60 ms ticha (odhad).
Ověřeno testy (hostové 68/68, backend 144, e2e simulátoru 12/12) a překladem firmwaru.
Další krok: Richard nahraje firmware, vyzkouší signály, příkaz hlasitosti, osobnost babičky
a nižší `wake_cutoff` (falešná spuštění); potom úklid diagnostiky, log od startu,
provisioning Wi-Fi (fáze 4) a zkouška s dětmi (fáze 5). Otevřené: další osobnosti (tchyně),
v úsporném režimu morče po signálu poslouchá až po navázání spojení (první slova se mohou
ztratit), nové trénování wake-up slova s Richardovými nahrávkami.

**Záložní wake-up slovo „Ahoj“ (11. 12. 2026, na desce ani skutečným hlasem nevyzkoušeno):**
druhý model `wakeword/models/ahoj.tflite` (62 kB), natrénovaný v cloudu stejným postupem jen
ze syntetických hlasů (1 074 placených požadavků OpenAI TTS). Spouští ho záměrně každé
„Ahoj …“ včetně „Ahoj mami“. Měření `evaluate.py` (okno 10): práh 0,90 → 4,2 % nespuštěno
(11,1 % s hlukem), 0,41 falešného spuštění za hodinu čtené češtiny; práh 0,80 (výchozí na
desce) → 2,8 % / 9,7 % / 0,82 za hodinu. „Ahoj morče“ mělo na stejné řeči 0. Oba modely jsou
ve firmwaru, běží jeden; vybírá klíč `wake_word` v NVS (`ahoj_morce` výchozí, `ahoj`),
`wake_cutoff` platí pro vybraný model (`docs/FIRST_FLASH.md`, oddíl 8). Ověřeno:
`check_model.py` (oba modely), hostové testy 71/71, překlad ESP-IDF v6.1.1 v Dockeru
(aplikace 1,62 MB, 48 % oddílu volných). Další krok: Richard nahraje firmware z CI, zapíše
`wake_word,data,string,ahoj` a vyzkouší; na PC `listen.py --config models/ahoj.json`.

**Nastavení z mobilu, více Wi-Fi sítí a hotspot (12. 12. 2026, na desce nevyzkoušeno):**
morče servíruje stránku nastavení na portu 80 (`http://morce.local` nebo IP adresa z logu,
heslo `setup_pass` z NVS): až pět Wi-Fi sítí, ladicí hodnoty, wake-up slovo, osobnost,
backend, token; po uložení restart. Po startu se připojí k nejsilnější známé síti
v dosahu; bez ní zapne hotspot `Morce-XXXX` (stránka na 192.168.4.1), totéž po držení
tlačítka 5 s. Bez `setup_pass` stránka ani hotspot neběží. Soubor nastavení se nově jmenuje
`nastaveni.txt` (stejný obsah), `/admin` do něj přidává řádek `setup_pass`. Návod:
`docs/FIRST_FLASH.md`, oddíl 9. Ověřeno: hostové testy 82/82 (výběr sítě, heslo, formulář),
překlad ESP-IDF v6.1.1 v Dockeru (aplikace 1,73 MB, 45 % oddílu volných), stránka
vykreslená v Chromiu v mobilním rozlišení. **Neověřeno:** Wi-Fi s více sítěmi, hotspot,
HTTP server, mDNS a dlouhý stisk na skutečné desce; captive portál není. Další krok:
Richard nahraje firmware z CI, přidá do souboru `setup_pass`, otevře stránku z mobilu
a vyzkouší druhou síť a hotspot. Odloženo (Richard): editor person a promptů, nahrávky
skutečných hlasů pro wake-up slovo.

**Richard (12. 12. 2026, zpráva v chatu, bez logu): firmware `ac1f7d0` po spuštění pořád
píská asi po 2 s.** Jedno kvíknutí je signál startu, takže se deska nejspíš restartuje
dokola. Pravděpodobná příčina (neověřená logem): hledání Wi-Fi sítí ukládalo 20 záznamů na
zásobník úlohy událostí (výchozích 2304 B) a přeteklo ho. Oprava: záznamy na haldě
a zásobník úlohy událostí 4608 B; ověřeno jen překladem. Když pískání zůstane, je potřeba
sériový log od startu (řádky `Guru Meditation`, `Backtrace`, `rst:`).

**Review rychlosti odpovědi (22. 12. 2026, kód se neměnil):** odpověď po částech čekání
zkracuje. Změřeno skutečným `gpt-6-luna` přes kód backendu z cloudového prostředí (36 dvojic,
bez historie, obě pořadí): text pro TTS je hotový za 0,6–0,7 s (medián) místo 1,1 s, rychlejší
v 35 z 36 případů, medián úspory 0,4–0,5 s. Dříve uvedených 75–430 ms byl jen rozdíl uvnitř
jednoho proudu (teď medián 190–250 ms). **Neměřeno:** STT, TTS, Vercel a deska.
Kde se dál čeká a co navrhuji (nic z toho není hotové):
1. `silence_ms` 1000 → 700 na stránce nastavení: o 0,3 s dřív, riziko useknutí dítěte v pauze.
2. Šum nad prahem řeči 20 ‰ vrací počítání ticha na nulu i jediným blokem 20 ms. Simulace
   s detektorem z repozitáře: 1 takový blok za sekundu prodlouží konec promluvy z 1,0 s
   v průměru na 1,7 s, 2 za sekundu na 3,3 s. Na desce je naměřený ruch až 31 ‰.
3. Firmware nevolá `esp_wifi_set_ps`, platí tedy výchozí úspora Wi-Fi v ESP-IDF; při povídání
   ji vypnout (`WIFI_PS_NONE`). Přínos nezměřený.
4. STT dostane nahrávku až po konci promluvy. ElevenLabs má průběžný přepis
   (`scribe_v3_live`, WebSocket, `pcm_16000`, ruční `commit`); češtinu ověřit.
5. Zařízení neloguje `clientFirstAudioMs`, i když ho klient počítá; bez toho nejde rychlost na
   desce porovnat.
Drobná chyba: `firstSegmentEnd` dělí větu i za zkratkou („… zeleninu, např.“) a třemi tečkami.
Ověřeno lokálně: lint, formát, typy, testy backendu 144, klienta 36, webu 47, protokolu 96,
integrace 7, hostové 82/82. E2e a překlad firmwaru se nespouštěly.

**Hotspot na desce funguje (Richard, 22. 12. 2026, zpráva v chatu, bez logu):** vlastní Wi-Fi
hračky pro nastavení běží. Tím je hotspot ověřený na hardwaru; jestli zmizelo pískání po 2 s,
Richard nepsal.

**Nové zadání (22. 12. 2026, PRD 0.3):** internetové rádio (3.5), aktualizace firmwaru na dálku
s potvrzením v administraci (3.6), z morčete bude veverka (3.7, osobnosti až v dalším kroku).
Pořadí práce: aktualizace, potom rádio.

**Aktualizace firmwaru na dálku (22. 12. 2026, protokol 1.8.0, firmware 0.2.0, na desce
nevyzkoušeno):**
- CI po zvýšení `PROJECT_VER` vydá firmware na GitHubu (`firmware-v…`), správce verzi potvrdí
  v `/admin` → Firmware, hračka ji stáhne při příštím připojení po 20 s klidu a potichu se
  restartuje. V úsporném režimu se sama ohlásí po 24 h. Popis: `PROTOCOL.md` 4.7.
- Když se nová verze do 10 minut nespojí s backendem nebo se deska restartuje, vrátí se
  předchozí a administrace to ukáže; stejné potvrzení se podruhé nezkouší.
- Potvrzení ukládá backend do Postgresu (`DATABASE_URL`, Neon); bez něj jen v paměti a po
  uspání funkce na Vercelu se ztratí.
- Ověřeno: hostové testy 91/91, testy backendu 152 (i proti skutečnému Postgresu 17), protokolu
  110, klienta 36, webu 47, integrace 7, e2e 13, překlad firmwaru (1,77 MB, 44 % místa volných).
  V emulátoru QEMU (varianta s flash v režimu DIO) naběhlo nové rozdělení paměti, verze 0.2.0
  stáhla 0.3.0 z místního serveru, restartovala se do ní a potvrdila ji; nepotvrzená se po
  restartu vrátila na 0.2.0, která to ohlásila. **Neověřeno:** stažení z GitHubu do desky, paměť při dvou TLS spojeních, potvrzení po spojení, `/firmware` na Vercelu.
- **Richard musí:** (1) jednou nahrát 0.2.0 přes USB kvůli novému rozdělení paměti
  (`docs/FIRST_FLASH.md` 10, nastavení zůstane), (2) připojit Neon (`docs/DEPLOYMENT.md` 4.3),
  (3) v `/admin` potvrdit 0.3.0: první skutečná zkouška aktualizace na dálku, zároveň rádio.

**Internetové rádio (22. 12. 2026, protokol 1.9.0, firmware 0.3.0, na desce nevyzkoušeno):**
- „Pusť rádio Beat“, „zapni Radiožurnál“, „pusť hudbu“ → backend pozná stanici z přepisu bez LLM
  a pošle `play_radio` s adresou; zvuk stahuje zařízení samo. 17 stanic v
  `apps/backend/src/radio.ts`; bez názvu hraje Radiožurnál, „pusť hudbu“ hraje Color. Neznámou
  stanici hračka odmítne a na dotaz řekne, co umí. Popis: `PROTOCOL.md` 4.8, `DEVICE.md`.
- Vypíná se **jen tlačítkem**. Výpadek backendu nevadí, výpadek streamu se zkouší obnovit,
  potom zvuk chyby. Během rádia se neinstaluje aktualizace.
- Simulátor hraje totéž v prohlížeči; v režimu MOCK tlačítko „Příkaz „Pusť rádio Beat!““.
- Ověřeno: hostové testy 95/95, testy protokolu 119, backendu 191, klienta 37, webu 48,
  integrace 7, e2e 15, překlad firmwaru (1,96 MB, 38 % místa volných). V emulátoru QEMU hrály
  nahrané ukázky tří skutečných streamů (MP3 i AAC) z místního serveru bez mezer a zvuk odpovídal
  ffmpegu (korelace 0,995 až 0,997); výpadek dat, spadlé spojení i chyba 404 dopadly podle návrhu.
- CI prošla a vydala `firmware-v0.3.0`.
- **Neověřeno:** cokoli na desce, hlavně HTTPS stream při současném WebSocketu (paměť),
  plynulost na Wi-Fi, hlasitost rádia a rozpoznávání názvů stanic skutečným přepisem.

**Ověřeno na desce (Richard, 23. 12. 2026, zpráva v chatu, bez logu):** aktualizace na dálku
z 0.2.0 na 0.3.0 proběhla a rádio hraje. Nevíme, které stanice, jak dlouho, jak hračka rozumí
názvům a jaká je volná paměť; návrat k předchozí verzi na desce nezkoušený.

**Nastavení každé hračky zvlášť (23. 12. 2026, protokol 1.10.0, bez nového firmwaru):**
- `/admin` → Hračky: název, jméno, osobnost (i vlastní popis), hlas, tempo řeči, výchozí rádio.
  Platí od další věty. Hračky rozlišuje `client.id`, další kus se objeví sám po připojení.
- Backend `apps/backend/src/devices.ts`, `GET`/`POST /devices` (`PROTOCOL.md` 9), uložení
  v databázi pod klíči `toy.<id>`. Rozhodnutí v `docs/DECISIONS.md`.
- Ověřeno testy: backend (dvě hračky zároveň, každá se svým nastavením, výpadek databáze, volba
  hlasem), e2e úpravy v administraci, vzhled na počítači i mobilu. **Neověřeno:** na Vercelu
  s Neonem a skutečnou hračkou, seznam hlasů se skutečným klíčem ElevenLabs. (Richard 23. 12.
  2026: nastavení na webu vidí a hlas změnil; hlas se pak začal trochu trhat, viz níže.)
- **Návrh dalšího kroku (neschválený):** firmware 0.4.0, který z administrace převezme hlasitost,
  citlivost mikrofonu, délku ticha a wake-up slovo, a potvrzení firmwaru jen pro vybranou hračku
  (nejdřív vyzkoušet na testovacím kusu).

**Trhaný hlas, volba modelů, sledování rychlosti (23. 12. 2026, protokol 1.11.0, bez nového
firmwaru):**
- Backend posílá začátek odpovědi se zásobou asi 400 ms (`apps/backend/src/playout.ts`). Příčina
  a měření v `docs/DECISIONS.md`.
- `/admin` → Hračky: model přepisu, odpovědí a hlasu pro každou hračku. Když vybraný hlas selže,
  mluví výchozí.
- `/admin` → Rychlost odpovědí: z čeho se skládá čekání na první zvuk podle hračky, modelů a hlasu,
  kolikrát se zvuk trhal a posledních 30 výměn. Ukládá se do databáze (`GET /exchanges`).
- Ověřeno: testy, skutečné proudy hlasu OpenAI z cloudu (bez zásoby 9 z 9 trhaných, se zásobou 0),
  skutečné odpovědi všech tří nabízených LLM.
- **První skutečná odpověď hračky po nasazení (záznam v databázi, 23. 12. 2026, výchozí hlas):**
  první zvuk za 2,11 s, z toho čekání na databázi 0 ms, přepis 0,29 s, odpověď LLM 1,56 s, hlas
  0,26 s, zásoba zvuku 2 ms; zvuk ani jednou nedošel. Je to jediné měření.
- **Kratší vymýšlení odpovědi:** zrychlený režim OpenAI (vypne ho `LLM_FAST_MODE=false`) a krátká
  první věta ve všech osobnostech. V měření z cloudu 0,42 s místo 0,74 s do hotové první věty; na
  hračce zatím neměřeno.
- **Neověřeno:** poslechem na hračce, hlavně s hlasem, který se trhal,
  modely hlasu `eleven_v4_turbo` a `eleven_multilingual_v2`, Scribe v2.

**Osobnosti veverek a další nastavení v administraci (23. 12. 2026, protokol 1.12.0, bez nového
firmwaru):**
- `/admin` → Osobnosti: název, jména pro přepnutí hlasem, text, s kým mluví, nejdelší odpověď,
  společný základ. Přidat, upravit i smazat jde bez nasazení. `/admin` → Limity: výměn za den a za
  minutu. U hračky nově zrychlený režim (ano/ne) a přemýšlení modelu.
- Výchozí veverka se raduje ze Secret Santy, zeptá se, kdo si ji vylosoval, a vyzve ho, ať řekne „já
  jsem“ a jméno. Přepíná také „tady …“, „jmenuju se …“, „vylosoval si tě …“, „přepni na …“; „změň
  osobnost“ vrací výchozí. Šest osobností pro konkrétní lidi je **jen v databázi** (osobní údaje).
- Backend `apps/backend/src/shared.ts`, `GET`/`POST /shared`, klíče `shared.*` v tabulce `settings`.
  Dlouhé odpovědi (až 1 000 znaků) se posílají postupně, aby se vešly do fronty hračky.
- Ověřeno: testy, e2e úprav v administraci, skutečné odpovědi všech sedmi osobností (`gpt-6-luna`).
- **Neověřeno na hračce:** jak přepis rozumí jménům, odpověď delší než 32 s, poslech.
- Hlasitost, citlivost mikrofonu, délka ticha a wake-up slovo z webu pořád čekají na firmware 0.4.0
  (neschválený). Hračka se dál budí slovem „Ahoj morče“.

**Veřejný návod `/veverka` (24. 12. 2026):** stránka webu bez hesla pro toho, kdo hračku dostal: jak
s ní mluvit, tlačítko, nová Wi-Fi přes hotspot, řešení potíží. Ostatní stránky a `/api/*` jsou dál
za heslem (`isPublicPath` v `apps/web/lib/access.ts`). Návod píše „Ahoj“ (Richard, 24. 12. 2026: hračka se budí na „Ahoj“, `wake_word=ahoj`; výchozí ve firmwaru je dál „Ahoj morče“, každý další kus se musí přepnout) a `Morce-XXXX`;
po změně wake-up slova nebo názvu hotspotu ho upravit. Ověřeno testy a místním buildem s heslem;
podle návodu na skutečné hračce nikdo nepostupoval.

**Návrh (neschválený):** nahrávání vzorků „ahoj“ přímo hračkou pro doladění wake-up slova.

## Historie

| Datum | Co se stalo |
| --- | --- |
| 6. 12. 2026 | Založen repozitář, PRD 0.2, instrukce pro agenty. |
| 6. 12. 2026 | Fáze 0: monorepo, protokol v1, mock backend, CI, `.env.example`. |
| 6. 12. 2026 | Fáze 1: klient protokolu, webový simulátor, administrace, integrační a e2e testy (mock). |
| 6. 12. 2026 | Fáze 1: konfigurace nasazení Railway a Vercel, `docs/DEPLOYMENT.md` (nenasazeno). |
| 6. 12. 2026 | Fáze 2: příkazy z přepisu („pískej“ → lokální zvuk), seznam lokálních zvuků v protokolu. |
| 6. 12. 2026 | Fáze 2: stavový automat zařízení, lokální zvuky (CC0), simulátor řízený automatem s offline režimem. |
| 6. 12. 2026 | Fáze 2: nastavitelné limity, `/status` se spotřebou a latencí, administrace, nastavení simulátoru. |
| 6. 12. 2026 | Úsporný režim spojení (4005/4006, stav `standby` v automatu), protokol 1.3.0. |
| 6. 12. 2026 | Skuteční poskytovatelé AI (ElevenLabs, OpenAI) za proměnnými, testy bez sítě. |
| 6. 12. 2026 | Backend na Vercelu (jedna funkce s WebSocketem) vedle Railway, návod Vercel-first. |
| 6. 12. 2026 | Fáze 3: firmware ESP-IDF v6.1.1 pro Atom, C++ jádro s hostovými testy, build a artefakty v CI. |
| 6. 12. 2026 | Dočasný výchozí hlas ElevenLabs (Jessica), `TTS_VOICE` do konce roku nepovinné. |
| 6. 12. 2026 | Konverzace: další otázka po odpovědi, bez řeči krátké kviknutí; protokol 1.4.0. |
| 6. 12. 2026 | Richard nasadil backend i web na Vercel s `AI_MODE=live`; fáze 1 ověřená se skutečným mikrofonem. |
| 6. 12. 2026 | Wake-up slovo „Ahoj morče“: první model microWakeWord ze syntetických hlasů, měření, test na PC (`wakeword/`). |
| 10. 12. 2026 | Deska dorazila. Návod na první nahrání z Windows `docs/FIRST_FLASH.md` podle dokumentace M5Stack (neověřený). |
| 10. 12. 2026 | První nahrání firmwaru do Atomu: start, tlačítko a lokální zvuk fungují (Richard). |
| 10. 12. 2026 | Inicializace kodeku ES8311 ve firmwaru (jen překlad), hlasitost a zesílení mikrofonu v Kconfig. |
| 10. 12. 2026 | Kodek ES8311 na desce funguje (Richard); hlasitější lokální zvuky, návod na Wi-Fi přes NVS. |
| 10. 12. 2026 | Roční token zařízení z administrace webu, protokol 1.5.0. |
| 10. 12. 2026 | Morče na desce online (Wi-Fi, TLS, token); mikrofon vrací `no_speech`, přidaná diagnostika. |
| 10. 12. 2026 | Mikrofon: čtení z I2S vrací dva kanály, firmware bere jen mikrofonní. |
| 10. 12. 2026 | Povídání na desce funguje (Richard). Wake-up slovo ve firmwaru, ověřené jen na PC. |
| 10. 12. 2026 | Wake-up slovo na desce funguje Richardovým hlasem; práh řeči 40 ‰. |
| 10. 12. 2026 | Odpověď po částech, osobnosti morčete („já jsem babička“), protokol 1.7.0. |
| 10. 12. 2026 | Ladicí hodnoty v NVS, příkaz „hlasitost N“ (protokol 1.6.0), kvíknutí po startu a po Wi-Fi; práh řeči zpět 20 ‰. |
| 11. 12. 2026 | Záložní wake-up slovo „Ahoj“: druhý model, oba ve firmwaru, přepínání klíčem `wake_word` v NVS. |
| 12. 12. 2026 | Stránka nastavení v morčeti (mobil), až pět Wi-Fi sítí, hotspot `Morce-XXXX`, soubor `nastaveni.txt`. |
| 22. 12. 2026 | Review rychlosti: odpověď po částech šetří 0,4–0,5 s (změřeno na LLM), návrhy dalšího zrychlení. |
| 22. 12. 2026 | PRD 0.3: rádio, aktualizace firmwaru na dálku, veverka místo morčete. Hotspot na desce funguje (Richard). |
| 22. 12. 2026 | Aktualizace firmwaru na dálku s potvrzením v administraci, protokol 1.8.0, firmware 0.2.0 (na desce nevyzkoušeno). |
| 22. 12. 2026 | Internetové rádio: backend, simulátor i firmware 0.3.0, protokol 1.9.0 (na desce nevyzkoušeno). |
| 23. 12. 2026 | Aktualizace na dálku 0.2.0 → 0.3.0 a rádio fungují na desce (Richard). |
| 23. 12. 2026 | Nastavení každé hračky zvlášť v administraci (osobnost, hlas, tempo, rádio), protokol 1.10.0, bez nového firmwaru. |
| 23. 12. 2026 | Zásoba zvuku proti trhání hlasu, modely pro každou hračku a sledování rychlosti v databázi, protokol 1.11.0. |
| 23. 12. 2026 | Kratší vymýšlení odpovědi: zrychlený režim OpenAI a krátká první věta. |
| 23. 12. 2026 | Osobnosti veverek a společné nastavení v administraci, zrychlený režim po hračkách, protokol 1.12.0. |
| 24. 12. 2026 | Veřejný návod k veverce na `/veverka` (bez hesla). |
