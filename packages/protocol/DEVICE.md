# Stavový automat zařízení

Chování morčete mezi tlačítkem / wake-up slovem, mikrofonem, reproduktorem a backendem.
Platí pro webový simulátor i budoucí firmware (PRD 4, fáze 2 a 3). Protokol na drátě popisuje
`PROTOCOL.md`; tady je, **co má klient dělat**.

- Referenční implementace (TypeScript): `packages/client/src/device.ts`, čistá funkce
  `deviceStep(stav, událost) → { stav, akce }`.
- Testovací scénáře: `fixtures/device/*.json`. Firmware (C++) je má projít v hostových testech
  stejně jako TypeScript.
- Automat nemá časovače, zvuk ani síť. Ty dodává prostředí: provede akce a hlásí události.
- Nastavení chování (`options`, není součástí stavu):

  | Volba | Výchozí | Význam |
  | --- | --- | --- |
  | `followUp` | `false` | Konverzace: po odpovědi morče samo poslouchá další otázku (oddíl 6). Simulátor ji zapíná nastavením „Čekání na další otázku“ > 0, scénář ji má v poli `options`. |

## 1. Stav

| Pole | Hodnoty | Význam |
| --- | --- | --- |
| `power` | `off`, `on` | Zařízení vypnuté / zapnuté. Vypnuté ignoruje vše kromě `power_on`. |
| `network` | `offline`, `standby`, `online` | `online`: spojení navázané (po `welcome`). `standby`: spojení teď není, ale backend je dostupný na vyžádání (úsporný režim, připojování). `offline`: backend nedostupný. |
| `activity` | viz níže | Co morče právě dělá. |
| `trigger` | `button`, `wake_word`, `ptt`, `follow_up` | Čím začala běžící výměna; `follow_up` = další otázka v konverzaci. |
| `simulated` | bool | Aktivace byla simulovaná (wake-up slovo v simulátoru). |
| `autoEnd` | bool | Promluva končí tichem (~1 s). Push-to-talk končí ručně. |
| `playing` | bool | Hraje zvuk (signál, odpověď, lokální zvuk). |
| `serverDone` | bool | Backend výměnu dokončil, dohrává se audio. |

Aktivity:

| `activity` | Morče | Poznámka |
| --- | --- | --- |
| `idle` | čeká | Jediný stav, kde se reaguje na wake-up slovo. |
| `activating` | poslouchá | Hraje signál `listening`; mikrofon se zapne, až signál dohraje a spojení je navázané. |
| `listening` | poslouchá | Mikrofon je zapnutý a audio jde na backend. |
| `processing` | zpracovává | Čeká na odpověď backendu. |
| `responding` | mluví | Hraje odpověď nebo lokální zvuk z příkazu. |
| `reacting` | mluví / chyba | Lokální zvuk mimo výměnu: reakce bez sítě, signál chyby nebo offline. |
| `radio` | hraje rádio | Internetové rádio (`PROTOCOL.md` 4.8); výměna už skončila, stream stahuje prostředí. |

Uživatelské rozhraní simulátoru odvozuje stav morčete takto: vypnuto (`power: off`),
poslouchá (`activating`, `listening`), zpracovává (`processing`), mluví (`responding`),
v `reacting` podle zvuku chyba (`error`), offline (`offline`), jinak mluví; offline (`idle`
s `network: offline`), čeká (`idle` online nebo ve `standby`), hraje rádio (`radio`). Chybu ukazuje ještě krátce po
zvuku `error`.

## 2. Události (vstupy)

| Událost | Kdo ji hlásí |
| --- | --- |
| `power_on`, `power_off` | Zapnutí / vypnutí. |
| `network_up`, `network_standby`, `network_down` | Klient protokolu, podle tabulky níže. |
| `wake_word` (`simulated?`) | Detektor wake-up slova (v simulátoru tlačítko SIMULACE). |
| `button` | Krátký stisk tlačítka na zařízení. |
| `ptt_down`, `ptt_up` | Jen simulátor: push-to-talk (mezerník, tlačítko Mluvit). |
| `stop` | Jen simulátor: tlačítko Stop v UI. |
| `file_sent` | Jen simulátor: prostředí odeslalo promluvu ze souboru celou. |
| `silence` | Detektor ticha: ~1 s ticha po řeči. |
| `no_speech` | Detektor ticha: od zapnutí mikrofonu nezazněla řeč (po aktivaci 5 s, u další otázky podle nastavení, výchozí 5 s). |
| `max_length` | Promluva dosáhla `maxUtteranceMs`. |
| `capture_failed` | Mikrofon nejde spustit. |
| `playback_done` | Všechno zařazené audio dohrálo. |
| `response_audio` | Přišlo audio odpovědi (stačí první rámec). |
| `local_sound` (`sound`) | Backend poslal `play_local_sound`. |
| `response_end` (`reason`) | Backend poslal `response_end`. |
| `watchdog` | Vypršel hlídací časovač (oddíl 4). |
| `radio` | Backend poslal `play_radio`. |
| `radio_failed` | Stream nehraje ani po opakovaných pokusech prostředí. |

Síťové události ze stavu klienta protokolu (`packages/client`, funkce `networkEvent`):

| Nový stav klienta | Předchozí stav / detail | Událost |
| --- | --- | --- |
| `connected` (po `welcome`) | | `network_up` |
| `standby` (backend zavřel s 4005) | | `network_standby` |
| `connecting` | `disconnected`, `standby` nebo detail `renew` (po 4006) | `network_standby` |
| `connecting` | jiný (pokus po výpadku) | `network_down` |
| `reconnecting`, `failed`, `disconnected` | | `network_down` |

Připojování po zapnutí, z úsporného režimu a obnova spojení tedy nejsou výpadek; výpadek je až
neúspěšný pokus (`reconnecting`) nebo odmítnutí (`failed`).

## 3. Akce (výstupy)

| Akce | Co má prostředí udělat |
| --- | --- |
| `connect`, `disconnect` | Připojit se k backendu (s reconnectem; když se už připojuje, nic) / odpojit se. |
| `play_sound` (`sound`) | Přehrát lokální zvuk (`PROTOCOL.md` 4.4). |
| `play_random_sound` (`from: offline_reaction`) | Přehrát náhodný zvuk z `squeak`, `squeak_long`, `purr`. |
| `stop_playback` | Okamžitě umlčet reproduktor a zahodit frontu. |
| `start_capture`, `stop_capture` | Zapnout / vypnout mikrofon. |
| `send_audio_start` (`trigger`, `simulated`) | Poslat `audio_start` a pak audio z mikrofonu. |
| `send_audio_end` (`reason`) | Poslat `audio_end` (pokud už neodešlo). |
| `send_cancel` (`reason`) | Poslat `cancel` a zahazovat audio té výměny. |
| `arm_watchdog` (`stage`) | Nastavit (přenastavit) hlídací časovač pro fázi. |
| `clear_watchdog` | Zrušit hlídací časovač. |
| `play_radio` | Začít stahovat a hrát stream z poslední zprávy `play_radio`; krátký výpadek řeší prostředí samo novým připojením. |
| `stop_radio` | Ukončit stream a okamžitě umlčet reproduktor. |

## 4. Hlídací časovač

Klient nesmí zůstat viset, když backend přestane odpovídat a spojení přitom nespadne.

| `stage` | Doba | Po vypršení |
| --- | --- | --- |
| `connecting` | `helloTimeoutMs` + 5 s | Morče je offline: ukončení¹, zvuk `offline`. |
| `listening` | `maxUtteranceMs` + 1 s | Jako `max_length`. |
| `processing` | `processingTimeoutMs` + 5 s | `cancel` (`client_error`), zvuk `error`. |
| `responding` | `maxResponseMs` + `processingTimeoutMs` | `cancel` (`client_error`), zvuk `error`. |

Limity jsou z `welcome.limits` (před prvním `welcome` výchozí hodnoty z `DEFAULT_LIMITS`).

## 5. Přechody

Nevyjmenovaná kombinace stavu a události nic nemění a nemá akce.

| Aktivita | Událost | Podmínka | Nová aktivita | Akce |
| --- | --- | --- | --- | --- |
| (vypnuto) | `power_on` | | `idle`, offline | `connect` |
| jakákoli | `power_off` | | vypnuto | ukončení¹, `disconnect` |
| jakákoli kromě `activating` | `network_up` | | beze změny, online | |
| `activating` | `network_up` | signál dohrál | `listening`, online | `start_capture`, `send_audio_start`, `arm_watchdog listening` |
| `activating` | `network_up` | hraje | beze změny, online | |
| `idle`, `reacting`, `radio` | `network_standby` | nebyla `standby` | beze změny, standby | |
| `activating` | `network_standby` | nebyla `standby` | beze změny, standby | `connect`, `arm_watchdog connecting` |
| `listening`, `processing` | `network_standby` | nebyla `standby` | `reacting`, standby | ukončení¹, `play_sound offline` |
| `responding` | `network_standby` | `serverDone` | beze změny, standby | |
| `responding` | `network_standby` | ne `serverDone` | `reacting`, standby | ukončení¹, `play_sound offline` |
| `radio` | `network_down` | | beze změny, offline | |
| jakákoli jiná | `network_down` | byla online | `reacting`, offline | ukončení¹, `play_sound offline` |
| `activating` | `network_down` | byla standby | `reacting`, offline | ukončení¹, `play_sound offline` |
| jiná | `network_down` | byla standby | beze změny, offline | |
| `idle` | `wake_word` | online | `activating` | `play_sound listening` |
| `idle` | `wake_word`, `button`, `ptt_down` | standby | `activating` | `connect`, `play_sound listening`, `arm_watchdog connecting` |
| `idle` | `wake_word` | offline | `reacting` | `play_random_sound offline_reaction` |
| `idle` | `button`, `ptt_down` | online | `activating` | `play_sound listening` |
| `idle` | `button`, `ptt_down` | offline | `reacting` | `play_sound offline` |
| `activating` | `playback_done` | online | `listening` | `start_capture`, `send_audio_start`, `arm_watchdog listening` |
| `activating` | `playback_done` | standby | beze změny | (čeká na `network_up`) |
| `activating` | `watchdog` | | `reacting`, offline | ukončení¹, `play_sound offline` |
| `activating` | `button`, `stop`, `ptt_up`² | | `idle` | ukončení¹ |
| `reacting` | `button`, `stop` | | `idle` | `stop_playback` |
| `listening` | `silence` | `autoEnd` | `processing` | `stop_capture`, `send_audio_end silence`, `arm_watchdog processing` |
| `listening` | `button`, `ptt_up`² | | `processing` | totéž s `released` |
| `listening` | `max_length`, `watchdog` | | `processing` | totéž s `max_length` |
| `listening` | `no_speech` | `autoEnd` | `reacting` | `send_cancel no_speech`, ukončení¹, `play_sound squeak` |
| `listening` | `capture_failed` | | `reacting` | `send_cancel client_error`, ukončení¹, `play_sound error` |
| `idle` | `file_sent` | online | `processing` | `arm_watchdog processing` |
| `processing` | `response_audio` | | `responding` | `arm_watchdog responding` |
| `processing`, `responding` | `local_sound` | | `responding` | `play_sound` (neznámý → `squeak`), `arm_watchdog responding` |
| `responding` | `response_end completed` | hraje | beze změny, `serverDone` | |
| `responding` | `response_end completed` | nehraje | po odpovědi³ | |
| `listening`, `processing` | `response_end completed` | | `idle` | ukončení¹ |
| `responding` | `playback_done` | `serverDone` | po odpovědi³ | |
| `reacting` | `playback_done` | | `idle` | |
| `listening`, `processing`, `responding` | `response_end cancelled` | | `idle` | ukončení¹ |
| `listening`, `processing`, `responding` | `response_end error` | | `reacting` | ukončení¹, `play_sound error` |
| `processing`, `responding` | `button` | | `idle` | `send_cancel button`, ukončení¹ |
| `listening`, `processing`, `responding` | `stop` | | `idle` | `send_cancel user`, ukončení¹ |
| `processing` | `radio` | | `radio` | `clear_watchdog`, `play_radio` |
| `radio` | `button`, `stop` | | `idle` | `stop_radio` |
| `radio` | `radio_failed` | | `reacting` | `stop_radio`, `play_sound error` |
| `radio` | `playback_done` | | beze změny (stream se zadrhl) | |
| `processing`, `responding` | `watchdog` | | `reacting` | `send_cancel client_error`, ukončení¹, `play_sound error` |

¹ Ukončení = při rádiu jen `stop_radio`; jinak podle stavu `stop_capture` (při poslechu), `clear_watchdog` (při aktivaci,
poslechu, zpracování a odpovědi) a `stop_playback` (když hraje), v tomto pořadí.
² `ptt_up` jen když výměnu začal `ptt_down`.
³ Po odpovědi: když je zapnutý `followUp`, výměna skončila tichem (`autoEnd`) a síť není
`offline`, začne další otázka bez signálu: `trigger: follow_up`, online `listening` s akcemi
`start_capture`, `send_audio_start follow_up`, `arm_watchdog listening`; ve `standby` (spojení
se obnovuje) `activating` bez zvuku s akcemi `connect`, `arm_watchdog connecting` a poslech
začne po `network_up`. Jinak `idle` s akcemi ukončení¹ (`clear_watchdog`).

## 6. Zásady

- **Bez sítě morče nikdy nezamrzne:** wake-up slovo dá náhodné písknutí, tlačítko signál
  offline. Ztráta spojení během výměny ji ukončí a vrátí morče do čekání (PRD 2, 3.3).
- **Wake-up slovo se ignoruje mimo `idle`.** Dokud nefunguje AEC, morče nesmí spustit samo sebe
  vlastním zvukem a přerušení řečí není (fáze 5).
- **Tlačítko vždy funguje:** začne poslech, ukončí promluvu, nebo zastaví odpověď.
- **Konverzace (`followUp`):** po odpovědi morče poslouchá další otázku, dokud dítě mluví.
  Když řeč nezazní (výchozí 5 s, v simulátoru nastavitelné), výměna se zruší (`cancel`
  s `no_speech`, backend nic nepřepisuje ani neplatí) a morče krátce kvíkne (`squeak`).
  Stejně skončí i poslech po aktivaci, ve kterém nikdo nepromluví. Push-to-talk konverzaci
  nezačíná, tlačítko a Stop ji kdykoli ukončí.
- **Spojení na vyžádání:** backend smí nečinné spojení zavřít (4005, `PROTOCOL.md` 6) a klient
  se připojí až při další aktivaci. Signál `listening` hraje během připojování, takže čekání
  na spojení je schované v něm. Když se spojení nenaváže do `helloTimeoutMs` + 5 s, morče je
  offline. Obnova spojení (4006) přijde jen mezi výměnami a klient se připojí hned.
- **Rádio** nemá hlídací časovač a hraje, dokud ho někdo nevypne tlačítkem. Morče přitom
  neposlouchá. Backend během něj může spojení zavřít nebo vypadnout, na rádio to nemá vliv.
- Zprávy backendu k výměně, která už skončila (např. `response_end cancelled` po místním
  zrušení), se ignorují.
