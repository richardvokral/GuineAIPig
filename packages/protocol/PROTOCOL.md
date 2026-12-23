# Protokol v1: klient ↔ backend

Stav: **v1**, platí od 6. 12. 2026. Společný pro webový simulátor i budoucí firmware ESP32.
Zdrojem pravdy pro validaci jsou schémata v `src/messages.ts`; strojově čitelná podoba je
v `schema/protocol-v1.schema.json` (generuje `npm run generate:schema`). Testovací data jsou
v `fixtures/`. Při změně protokolu zvyš verzi, uprav tento dokument, schémata i fixtures.

## 1. Transport

- WebSocket přes TLS: `wss://<backend>/ws`. Lokálně `ws://localhost:8787/ws`.
- **Textový rámec** = jedna řídicí zpráva v JSON (UTF-8), objekt s polem `type`. Nejvýš 8 KiB.
- **Binární rámec** = audio, nic jiného. Bez hlavičky, jen vzorky.
- Neznámá pole v JSON se ignorují (dopředná kompatibilita). Neznámý `type` je chyba.

### Formát audia (oba směry)

| Vlastnost | Hodnota |
| --- | --- |
| Kódování | PCM signed 16-bit little-endian (`pcm_s16le`) |
| Kanály | 1 (mono) |
| Vzorkování | 16 000 Hz |
| Velikost rámce | sudý počet bajtů, nejvýš 16 384 B (512 ms); doporučeno 20–100 ms (640–3 200 B) |

Zařízení s kodekem na 24 kHz převádí vzorkování samo. Backend převádí výstup TTS na 16 kHz.

## 2. Životní cyklus spojení

```text
klient                                   backend
  │── (otevření WebSocketu) ─────────────▶│
  │── hello ─────────────────────────────▶│  do 5 s, jinak hello_timeout + zavření 4003
  │◀──────────────────────────── welcome ──│  nebo error unauthorized / unsupported_protocol + zavření
  │◀─────── ping / pong (oba směry) ─────▶│  každých 15 s
  │          … konverzační výměny …        │
```

- Dokud klient nedostane `welcome`, nesmí posílat nic jiného než `hello`. Jiná zpráva před
  `hello` je fatální chyba `invalid_message` a zavření 4000.
- Druhé `hello` ve stejném spojení je nefatální `invalid_message`.

## 3. Zprávy

Pole označená `?` jsou volitelná. `exchangeId` je řetězec 1–64 znaků `[A-Za-z0-9_-]`,
generuje ho klient a v rámci spojení má být jedinečný.

### 3.1 Klient → backend

| `type` | Pole | Význam |
| --- | --- | --- |
| `hello` | `protocol: 1`, `client: { kind: "simulator" \| "device", id, version }`, `token?`, `persona?`, `capabilities?`, `failedUpdate?` | Úvod spojení. `id` 1–64 znaků `[A-Za-z0-9_-]`, `version` 1–32 znaků. `token` viz oddíl 7, `persona` oddíl 4.5. `capabilities` (od 1.8.0) = co klient umí navíc: nejvýš 16 názvů po 1–32 znacích `[a-z0-9_]`; bez uvedené schopnosti backend příslušnou zprávu neposílá, neznámé názvy ignoruje. `failedUpdate` viz oddíl 4.7. |
| `audio_start` | `exchangeId`, `trigger: "button" \| "wake_word" \| "ptt" \| "file" \| "follow_up"`, `simulated?: boolean` | Začátek promluvy. Následují binární rámce z mikrofonu. `simulated: true` = událost vyvolaná simulátorem (např. simulované wake-up slovo). `follow_up` = morče po své odpovědi samo poslouchá další otázku (`DEVICE.md`). |
| `audio_end` | `exchangeId`, `reason: "released" \| "silence" \| "max_length" \| "file_end"` | Konec promluvy. |
| `cancel` | `exchangeId`, `reason: "button" \| "user" \| "client_error" \| "no_speech"` | Zrušení výměny: zastavit zpracování i přehrávání. Idempotentní. `no_speech` = klient během poslechu nezaslechl řeč (výměna skončí bez přepisu a bez placených volání). |
| `ping` | `id` (celé číslo ≥ 0), `t` (čas odesílatele v ms) | Udržení spojení. |
| `pong` | `id`, `t` (zkopírované z `ping`) | Odpověď na `ping` backendu. |

### 3.2 Backend → klient

| `type` | Pole | Význam |
| --- | --- | --- |
| `welcome` | `protocol: 1`, `sessionId`, `mode: "mock" \| "live"`, `serverVersion`, `audio: { format, sampleRate, channels }`, `limits` (oddíl 5) | Spojení přijato. `mode: "mock"` = odpovědi jsou simulované, klient to musí zřetelně zobrazit. |
| `transcript` | `exchangeId`, `text` | Přepis promluvy. |
| `response_start` | `exchangeId`, `text`, `persona?` | Začátek hlasové odpovědi. `text` je celé znění, nebo při odpovědi po částech (oddíl 4.6) jen její začátek. Následují binární rámce s audiem. `persona` viz oddíl 4.5. |
| `play_local_sound` | `exchangeId`, `sound`, `volume?` | Pokyn přehrát lokální zvuk (oddíl 4.4). Používá se místo TTS u příkazů („pískej“). |
| `response_end` | `exchangeId`, `reason: "completed" \| "cancelled" \| "error"`, `metrics?`, `text?` | Konec výměny. Viz invariant níže. `text` = celé znění odpovědi, když `response_start.text` nesl jen začátek (oddíl 4.6). |
| `play_radio` | `exchangeId`, `name`, `url` | Pokyn hrát internetové rádio (oddíl 4.8). Jen pro klienta se schopností `radio`. |
| `firmware_update` | `updateId`, `version` | Potvrzená verze firmwaru (oddíl 4.7). Jen pro zařízení se schopností `firmware_update`, mimo výměnu. |
| `error` | `code`, `message`, `fatal: boolean`, `exchangeId?` | Chyba. Kódy v oddílu 6. `message` je pro log, ne pro dítě. |
| `ping` | `id`, `t` | Udržení spojení. |
| `pong` | `id`, `t` | Odpověď na `ping` klienta. |

`metrics` (všechna pole volitelná, celé milisekundy ≥ 0): `sttMs` (trvání STT), `llmMs`
(trvání LLM; při odpovědi po částech jen do konce první části), `ttsMs` (od začátku syntézy
do prvního audia),
`firstAudioMs` (od přijetí `audio_end` do odeslání prvního audio rámce), `totalMs`
(od `audio_end` do `response_end`), `responseAudioMs` (délka odeslaného audia).

**Zásoba zvuku.** Zařízení hraje první rámec hned a vlastní zásobu nemá. Backend proto začátek
odpovědi drží, dokud nemá asi 400 ms zvuku (u hlasu pomalejšího než řeč víc, nejvýš 1,5 s čekání),
a pak ho pošle najednou. Když klientovi zvuk přesto dojde, naplní zásobu znovu. Rámce odpovědi mají
64 ms (2 048 B), poslední rámec části může být kratší.

## 4. Konverzační výměna

### 4.1 Běžný průběh

```text
klient                                   backend
  │── audio_start {exchangeId: "a1"} ────▶│
  │══ binární rámce (mikrofon) ══════════▶│
  │── audio_end {exchangeId: "a1"} ──────▶│
  │◀──────────────── transcript {"a1"} ────│
  │◀──────────── response_start {"a1"} ────│
  │◀══════════ binární rámce (odpověď) ════│
  │◀────────────── response_end {"a1"} ────│  reason: completed
```

Příkaz (oddíl 4.4): místo `response_start` + audio přijde `play_local_sound`, pak `response_end`.

```text
  │◀──────────────── transcript {"a1"} ────│  „Pískej!“
  │◀──── play_local_sound {"a1", squeak} ──│
  │◀────────────── response_end {"a1"} ────│  reason: completed
```

### 4.2 Pravidla

1. **Invariant:** na každé `audio_start` pošle backend právě jedno `response_end` se stejným
   `exchangeId` (pokud spojení nespadne). Klient se podle něj vždy vrátí do čekání.
2. Současně běží nejvýš jedna výměna. Nové `audio_start` během běžící výměny ji zruší
   (`response_end` s `reason: "cancelled"`) a začne novou.
3. Binární rámce od klienta patří k právě nahrávané výměně (mezi `audio_start` a `audio_end`).
   Rámec mimo nahrávání backend zahodí a jednou za výměnu pošle nefatální `unexpected_audio`.
4. Binární rámce od backendu patří k výměně z posledního `response_start`. Po `cancel` klient
   zahazuje binární rámce až do dalšího `response_start`. Pořadí zaručuje TCP, hlavička není potřeba.
5. `audio_end` nebo `cancel` s neznámým nebo už ukončeným `exchangeId`: `audio_end` vrátí
   nefatální `unknown_exchange`; `cancel` se tiše ignoruje.
6. Chyba během výměny = `error` s `exchangeId`, potom `response_end` s `reason: "error"`.
7. Prázdný přepis (nic nerozpoznáno) = chyba `no_speech`.
8. Po `response_end` s `completed` klient dohraje audio, které už má, a vrátí se do čekání.
9. `cancel` zastaví klienta okamžitě (nečeká na backend). Backend přeruší STT/LLM/TTS
   a pošle `response_end` s `cancelled`.

### 4.3 Stavový automat klienta

```text
          ┌──────────── response_end / chyba / cancel ────────────┐
          ▼                                                       │
 čeká ── audio_start ──▶ poslouchá ── audio_end ──▶ zpracovává ── response_start ──▶ mluví
  ▲                                                                                   │
  └──────────────────────── response_end + dohrané audio ─────────────────────────────┘
```

Dostupnost sítě je samostatný stav (`offline`): ztráta spojení ukončí běžící výměnu a klient se
vrátí do čekání, jakmile se znovu připojí.

### 4.4 Lokální zvuky a příkazy

Zařízení má ve flash sadu krátkých zvuků. Backend ani klient neposílají jejich audio, jen název.

| Název | Kdy |
| --- | --- |
| `squeak` | Příkaz „pískej“; náhodná reakce bez sítě. Výchozí zvuk. |
| `squeak_long` | Náhodná reakce bez sítě. |
| `purr` | Příkaz „vrň“; náhodná reakce bez sítě. |
| `listening` | Začátek poslechu (aktivní mikrofon). |
| `error` | Chyba výměny (backend, timeout). |
| `offline` | Bez spojení s backendem. |
| `setup` | Režim nastavení Wi-Fi (zařízení). |

Pravidla:

1. Neznámý název v `play_local_sound` klient nahradí zvukem `squeak` (dopředná kompatibilita).
   Nepovinné pole `volume` (od 1.6.0, celé číslo 0–10, 0 = ticho) znamená: nastav si tuto
   hlasitost, ulož ji a zvuk přehraj už s ní. Posílá ho příkaz „hlasitost osm“ / „hlasitost na
   8“. Na desce je krok 3 dB a stupeň 8 odpovídá 0 dB kodeku; simulátor bere `volume / 10`.
   Starší klient pole ignoruje a jen zapíská.
2. Příkazy rozpoznává **backend z přepisu**, ne zařízení. Příkaz je jen krátká rozkazovací věta
   („Pískej!“, „Morčátko, zapískej, prosím.“). Otázka nebo vyprávění („Proč pískáš?“) příkaz
   není a jde do LLM. U příkazu se nevolá LLM ani TTS.
3. Bez sítě zařízení po wake-up slovu přehraje náhodný zvuk z `squeak`, `squeak_long`, `purr`
   (stavový automat zařízení, `DEVICE.md`).

### 4.5 Osobnost hračky

Backend má pojmenované osobnosti (prompty pro LLM, od 1.12.0 v databázi a společné všem hračkám,
oddíl 9); protokol přenáší jen jejich identifikátor (1–32 znaků `[a-z0-9_]`, od 1.7.0). Osobnost si
pamatuje **klient**. U zařízení ji od 1.10.0 drží i backend v nastavení hračky (oddíl 9). Backend
s databází se řídí jen svým nastavením, `hello.persona` platí pro simulátor a backend bez databáze.

1. Klient posílá uloženou osobnost v `hello.persona`. Bez pole nebo s neznámým identifikátorem
   platí výchozí osobnost (`default`).
2. Změnu rozpozná backend z přepisu: krátká věta „já jsem Zuzka“, „tady Zuzka“, „jmenuju se
   Zuzka“, „vylosovala si tě Zuzka“ nebo „přepni na Zuzku“ přepne na osobnost, která má slovo
   „Zuzka“ mezi spouštěči. Výchozí osobnost se na jméno ptá, stačí jí proto jméno samotné. „Změň
   osobnost“ bez jména vrátí výchozí. Odpověď na tuto větu už tvoří nová osobnost a její
   `response_start` nese pole `persona`.
3. Klient si `response_start.persona` uloží (zařízení do NVS, klíč `persona`) a příště ji pošle
   v `hello`. Starší klient pole ignoruje; osobnost pak platí jen do konce spojení.
4. Při změně osobnosti backend zahodí krátkodobý kontext konverzace.
5. Volbu hlasem backend u zařízení uloží i do nastavení hračky.

### 4.6 Odpověď po částech

Aby první zvuk přišel dřív, backend (výchozí chování od 1.7.0) nečeká na celou odpověď LLM:
první větu pošle do TTS hned a zbytek dosyntetizuje za ní. Pro klienta se mění jen texty:

1. `response_start.text` je první část odpovědi. Audio obou částí přijde jako jeden souvislý
   proud binárních rámců.
2. Když má odpověď další část, `response_end.text` nese celé znění. Bez pole platí text
   z `response_start`. Při zrušení nebo chybě pole chybí.
3. Proměnná backendu `REPLY_STREAMING=false` vrátí původní chování (celá odpověď najednou).

### 4.7 Aktualizace firmwaru (od 1.8.0)

Verzi vybírá správce v administraci webu (oddíl 9). Zařízení se o ní dozví při nejbližším
`hello` a stáhne si ji samo přímo z GitHubu, ne přes backend.

```text
zařízení                                 backend
  │── hello {version: "0.2.0", capabilities: ["firmware_update"]} ─▶│
  │◀──────────────────────────────────────────────────── welcome ──│
  │◀──────────── firmware_update {updateId: "u1", version: "0.3.0"} │  potvrzená verze ≠ běžící
```

- Backend zprávu pošle krátce po `welcome` (nečeká se na ni), jen když se potvrzená verze liší
  od `client.version`. Potvrdit jde i starší vydanou verzi.
- `version` má tvar `číslo.číslo.číslo`. **Adresu souboru si zařízení skládá samo** z pevného
  začátku ve firmwaru: `<vydání na GitHubu>/firmware-v<version>/guineapig.bin`. Backend ani
  nikdo, kdo by ho ovládl, tak nemůže podstrčit soubor odjinud.
- Zařízení stahuje, jen když nic nedělá; aktivace stahování přeruší a zkusí se později znovu.
- Po restartu se nová verze potvrdí až po prvním `welcome`. Do té doby se při dalším restartu
  vrátí předchozí verze.
- `updateId` je nové s každým potvrzením. Verzi, po které se vrátila předchozí, zařízení se
  stejným `updateId` znovu nezkouší; nové potvrzení téže verze ji zkusí znovu.
- `hello.failedUpdate: { updateId, version, reason }` hlásí poslední nepovedenou aktualizaci:
  `download` = nešla stáhnout nebo zapsat, `rolled_back` = nenaběhla a běží předchozí verze.

### 4.8 Internetové rádio (od 1.9.0)

„Pusť rádio Beat“ rozpozná backend z přepisu (stejně jako příkazy v oddílu 4.4, bez LLM). Zvuk
přes backend neteče: klient dostane adresu a stahuje si stream sám.

```text
klient                                 backend
  │◀── transcript {"a1", "Pusť rádio Beat!"} ──│
  │◀── play_radio {"a1", "Beat", "https://…"} ─│
  │◀── response_end {"a1", completed} ─────────│   výměna končí, rádio hraje dál
```

- Zprávu dostane jen klient, který v `hello.capabilities` uvedl `radio`. Ostatním backend
  odpoví hlasem, že rádio neumí.
- `name` je název stanice (1–64 znaků), `url` stream MP3 nebo AAC (ADTS), vždy `https://`,
  nejvýš 512 znaků ASCII bez mezer. Seznam stanic je v `apps/backend/src/radio.ts`.
- Bez názvu stanice hraje výchozí stanice (u zařízení podle nastavení hračky, oddíl 9). Neznámou stanici a otázku „Jaká rádia umíš?“ vyřídí
  backend běžnou hlasovou odpovědí (`response_start` + audio).
- Rádio vypíná klient (tlačítko, Stop) a backendu to nehlásí. Úsporný režim, obnova ani výpadek
  spojení s backendem hrající rádio neruší. Chování klienta: `DEVICE.md`.

## 5. Limity a timeouty

Backend je posílá ve `welcome.limits` a sám je vynucuje. Výchozí hodnoty:

| Pole | Výchozí | Chování při překročení |
| --- | --- | --- |
| `helloTimeoutMs` | 5 000 | `hello_timeout`, zavření 4003 |
| `maxUtteranceMs` | 15 000 | Klient musí sám ukončit nahrávání (`audio_end` s `max_length`). Backend toleruje +500 ms, pak `audio_too_long`. |
| `minUtteranceMs` | 300 | `audio_too_short` |
| `audioIdleTimeoutMs` | 5 000 | Během nahrávání žádný rámec ani `audio_end`: `timeout` |
| `processingTimeoutMs` | 20 000 | Od `audio_end` do `response_start`: `timeout` |
| `maxResponseMs` | 30 000, backend posílá 80 000 | Delší odpověď backend usekne (bez chyby). Audio posílá nejvýš asi 20 s před přehráváním, aby se zařízení vešlo do fronty (32 s). |
| `pingIntervalMs` | 15 000 | Interval `ping` v obou směrech |
| `connectionTimeoutMs` | 45 000 | Backend od klienta nic nepřijal: zavření 4004. Klient bez `pong` do 10 s spojení zavře a připojí se znovu. |
| `maxExchangesPerMinute` | 10 | `rate_limited` |
| `maxJsonBytes` | 8 192 | `invalid_message` |
| `maxBinaryBytes` | 16 384 | `invalid_message`, rámec zahozen |

Denní limit výměn celého backendu (`DAILY_EXCHANGE_LIMIT`) vrací `daily_limit_reached`.
Nastavitelné proměnnými prostředí backendu: `MAX_UTTERANCE_MS` (3 000–30 000),
`MAX_EXCHANGES_PER_MINUTE`, `DAILY_EXCHANGE_LIMIT`. Oba počty výměn jde od 1.12.0 změnit
i v administraci (oddíl 9), ta má přednost a platí hned; `welcome` je pak neukazuje. Délku odpovědi
určuje osobnost ve znacích. Klient se vždy řídí hodnotami z `welcome.limits`.

## 6. Chybové kódy

| `code` | Fatální | Kdy |
| --- | --- | --- |
| `invalid_message` | jen před `welcome` | Nevalidní JSON, neznámý `type`, chybná pole, příliš velká zpráva |
| `unsupported_protocol` | ano | `hello.protocol` ≠ 1 |
| `unauthorized` | ano | Chybějící, neplatný nebo prošlý token |
| `hello_timeout` | ano | `hello` nepřišlo včas |
| `unknown_exchange` | ne | `audio_end` k neznámé nebo ukončené výměně |
| `unexpected_audio` | ne | Binární rámec mimo nahrávání |
| `audio_too_short` | ne | Promluva kratší než `minUtteranceMs` |
| `audio_too_long` | ne | Promluva delší než `maxUtteranceMs` + tolerance |
| `no_speech` | ne | Přepis je prázdný |
| `timeout` | ne | Překročen `audioIdleTimeoutMs` nebo `processingTimeoutMs` |
| `rate_limited` | ne | Překročen `maxExchangesPerMinute` |
| `daily_limit_reached` | ne | Vyčerpán denní limit backendu |
| `stt_failed` / `llm_failed` / `tts_failed` | ne | Selhal poskytovatel AI |
| `internal_error` | ne | Jiná chyba backendu |

Po fatální chybě backend zavře spojení.

### Kódy zavření WebSocketu

| Kód | Význam | Má se klient znovu připojit? |
| --- | --- | --- |
| 1000 | Běžné ukončení | ne (klient ho vyvolal sám) |
| 1001 | Backend se vypíná | ano |
| 1009 | Rámec větší než 64 KiB | ano |
| 4000 | Chyba protokolu | ano, s prodlevou |
| 4001 | Neautorizováno | jen s novým tokenem; opakované selhání = stop |
| 4002 | Nepodporovaná verze protokolu | ne |
| 4003 | `hello` nepřišlo včas | ano |
| 4004 | Spojení bez aktivity | ano |
| 4005 | Úsporný režim: backend zavřel nečinné spojení (`IDLE_DISCONNECT_MS`) | ne sám; až při další aktivaci (tlačítko, wake-up slovo) |
| 4006 | Obnova spojení: dosažena maximální délka spojení (`MAX_CONNECTION_MS`) | ano, hned a bez signálu offline |

Backend zavírá kódy 4005 a 4006 jen mezi výměnami (žádná výměna neběží). Na Vercelu jsou obě
pojistky zapnuté ve výchozím stavu (funkce smí běžet nejvýš 300 s a platí se za dobu, kdy je
spojení otevřené); jinde jsou vypnuté, pokud je nenastavíš. Jak klient mapuje tyto stavy na
události zařízení, popisuje `DEVICE.md` oddíl 2.

## 7. Autentizace

`hello.token` je podepsaný token:

```text
gp1.<payload>.<podpis>
payload = base64url(JSON {"kind": "simulator" | "device" | "admin", "sub": "...", "iat": <s>, "exp": <s>})
podpis  = base64url(HMAC-SHA256(SESSION_TOKEN_SECRET, "gp1." + payload))
```

- Platnost se kontroluje jen při `hello`. Simulátor dostává token s platností 10 minut
  od webu (`/api/token`), který zná stejné `SESSION_TOKEN_SECRET` jako backend.
- `token.kind` se musí shodovat s `hello.client.kind`. Maximální platnost tokenu je 24 h,
  pro `kind: "device"` 366 dní.
- `kind: "admin"` platí jen pro HTTP `/status` a `/firmware` (oddíl 9), na WebSocketu neprojde (žádný klient
  nemá `kind` `admin`). Web ho vydává sám sobě s platností 60 s.
- Token zařízení (od 1.5.0) vydává administrace webu (`POST /api/device-token`) s platností
  366 dní; zařízení ho má uložený v NVS (`device_token`) a posílá ho při každém `hello`.
  Jednotlivý token zneplatnit nejde; výměna `SESSION_TOKEN_SECRET` zneplatní všechny.
- Bez nastaveného `SESSION_TOKEN_SECRET` backend autentizaci vypne, ale jen v režimu `mock`.
  V režimu `live` bez tajemství nenastartuje.

## 8. Udržení spojení a reconnect

- Obě strany posílají `ping` každých `pingIntervalMs`; druhá strana hned odpoví `pong`
  se stejným `id` a `t`. Odesílatel z `t` spočítá RTT.
- Jakákoli přijatá zpráva prodlužuje životnost spojení.
- Klient se po ztrátě spojení připojuje znovu s prodlevou
  `min(30 s, 0,5 s × 2^pokus) × náhoda(0,5–1)`; po `welcome` se počítadlo pokusů nuluje.
- Před každým novým připojením si simulátor vyžádá nový token.
- Krátkodobý kontext konverzace drží backend podle `client.id` 5 minut, reconnect ho tedy neztratí.
- Po 4005 (úsporný režim) se klient sám nepřipojuje; připojí se při další aktivaci a promluvu
  začne až po `welcome`. Po 4006 se připojí hned (bez prodlevy z backoffu).
- Na Vercelu může nové spojení skončit na jiné instanci; krátkodobý kontext a denní limit jsou
  pak oddělené pro každou instanci.

## 9. HTTP rozhraní backendu

Vedle WebSocketu má backend HTTP endpointy (typy v `src/http.ts`):

| Endpoint | Přístup | Obsah |
| --- | --- | --- |
| `GET /healthz` | veřejný | `status`, `mode`, `version`, `uptimeS`, počet spojení, `authRequired` |
| `GET /status` | `Authorization: Bearer <token kind admin>`; bez `SESSION_TOKEN_SECRET` (jen mock) volný | Limity, dnešní spotřeba (výměny podle výsledku, příkazy, chyby podle kódu, sekundy audia), naposledy viděné klienty |
| `GET /firmware` | jako `/status` | Vydané verze firmwaru, potvrzená verze, co naposledy hlásila zařízení |
| `POST /firmware` | jako `/status` | Tělo `{"version": "0.3.0"}` potvrdí vydanou verzi, `{"version": null}` potvrzení zruší. Odpověď jako `GET`. Nevydaná verze = 404. |
| `GET /devices` | jako `/status` | Hračky, které se už někdy připojily, nastavení každé z nich a možnosti (osobnosti, hlasy, stanice, modely). Od 1.10.0. |
| `POST /devices` | jako `/status` | Tělo `{"id": "atom-…", "settings": {…}}` nahradí celé nastavení hračky; chybějící pole = výchozí hodnota. Odpověď jako `GET`. Neplatná hodnota = 400, hračka, která se nikdy nepřipojila = 404. |
| `GET /shared` | jako `/status` | Osobnosti společné všem hračkám, jejich společný základ a limity výměn (typ `SharedStatus`). Od 1.12.0. |
| `POST /shared` | jako `/status` | Jedna změna: `{"persona": {…}}` uloží osobnost, `{"deletePersona": "id"}` ji smaže (u výchozí vrátí původní text), `{"common": {…}}` nahradí společný základ a limity. Odpověď jako `GET`. Neplatná hodnota nebo slovo, které už má jiná osobnost = 400. |
| `GET /exchanges` | jako `/status` | Časy posledních 500 výměn, nejnovější první (typ `ExchangeRecord`): fáze odpovědi, použité modely a hlas, výsledek, kolikrát klientovi došel zvuk. Od 1.11.0. |

`/status` ani `/exchanges` neobsahují přepisy ani odpovědi. Statistiky v `/status` jsou jen
v paměti procesu. Potvrzená verze, hlášení zařízení, nastavení hraček, osobnosti a časy výměn (nejvýš 20 000)
jsou v databázi (`DATABASE_URL`), bez ní také jen v paměti.

**Nastavení hračky** (od 1.10.0, typ `DeviceSettings`): `label` (název v administraci), `name`,
`persona`, `voice`, `speed`, `station`, od 1.11.0 `sttModel`, `llmModel` a `ttsModel` (ID
`poskytovatel:model` z nabídky) a od 1.12.0 `fastMode` (zrychlený režim LLM) a `reasoning` (jak
dlouho LLM přemýšlí). Pole `personality` a `audience` z verze 1.10.0 nahradily osobnosti v `/shared`.
Hračku určuje `client.id`; Atom ho skládá z MAC adresy čipu. Hodnoty používá jen backend, zařízení
je nedostává, proto fungují s každou verzí firmwaru. Backend je čte při každém `audio_start`
zařízení, takže změna platí od další promluvy; stejně čte i společné nastavení. Když se nestihne
načíst během nahrávání, čeká se na něj nejvýš 200 ms a pak platí poslední známé; hračka, kterou proces ještě nezná, čeká nejvýš 3 s od `audio_start`. Když vybraný hlas nebo
model hlasu selže, hračka odpoví výchozím.
