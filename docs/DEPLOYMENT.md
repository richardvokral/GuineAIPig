# Nasazení

> **Stav:** Richard 6. 12. 2026 nasadil backend i web na **Vercel** podle tohoto návodu
> (`AI_MODE=live`, ElevenLabs + OpenAI) a simulátor se skutečným mikrofonem funguje.
> Railway (oddíl 6) zatím nikdo nezkoušel. Nasazení spouští Richard (nebo agent s jeho
> výslovným souhlasem).

## Přehled

Výchozí varianta (Richardova volba): **všechno na Vercelu**, hlas ElevenLabs, odpovědi OpenAI.
Railway zůstává jako alternativa pro backend (oddíl 6).

| Část | Kde | Konfigurace v repozitáři |
| --- | --- | --- |
| Backend (`apps/backend`): WebSocket `/ws`, `/healthz`, `/status`, `/firmware` | Vercel, projekt s Root Directory `apps/backend`, jedna funkce `api/ws.js`, region Frankfurt (`fra1`) | `apps/backend/vercel.json`, `apps/backend/api/ws.js` |
| Web (`apps/web`): `/simulator`, `/admin`, `/api/token` | Vercel, projekt s Root Directory `apps/web`, region `fra1` | `apps/web/vercel.json` |
| Backend – alternativa | Railway, služba `backend`, Amsterdam | `.railway/railway.ts` |

## 1. Co stojí peníze a jaké jsou limity

- **Vercel Hobby** je zdarma, ale jen pro osobní nekomerční použití. WebSocket drží funkci
  (instanci s 2 GB paměti) po celou dobu spojení a to se počítá do *Provisioned Memory*
  (Hobby 360 GB-h měsíčně). Funkce smí běžet nejvýš 300 s. Po překročení limitů Hobby Vercel
  **pozastaví všechna nasazení týmu**. Proto backend na Vercelu ve výchozím stavu zavře spojení
  po 120 s bez výměny (`IDLE_DISCONNECT_MS`, kód 4005; simulátor se připojí při další aktivaci)
  a otevřené spojení obnoví po 200 s mezi výměnami (`MAX_CONNECTION_MS`, kód 4006). Hrubý odhad:
  jedna krátká konverzace ≈ 3 minuty spojení ≈ 0,1 GB-h, tedy řádově tisíce konverzací měsíčně.
  Spotřebu sleduj ve Vercelu (Usage).
- **ElevenLabs** (hlas `eleven_flash_v2_5`, přepis `scribe_v3`): Free tarif má 20 000 znaků
  hlasu Flash a několik hodin přepisu měsíčně a **nezahrnuje komerční licenci**. Placeně
  přibližně 0,04 $ za 1 000 znaků hlasu a 0,20 $ za hodinu přepisu.
- **OpenAI** (`gpt-6-luna`): 0,10 $ za 1M vstupních a 0,50 $ za 1M výstupních tokenů, jedna
  odpověď stojí zlomek centu.
- **Odpověď po částech** (výchozí): první věta odpovědi jde do hlasu hned, zbytek za ní,
  takže delší odpověď začne hrát dřív. Stojí to o jedno volání TTS víc na odpověď (znaků
  stejně). `REPLY_STREAMING=false` vrátí původní chování (celá odpověď najednou).
- **Pojistky v kódu:** `DAILY_EXCHANGE_LIMIT` (výchozí 200 výměn za den),
  `MAX_EXCHANGES_PER_MINUTE` (10 na klienta), obojí jde změnit i v `/admin`; délka promluvy 15 s,
  délka odpovědi podle osobnosti (400 znaků, nejvýš 1 000). **Pozor:** na Vercelu se limity a statistiky počítají zvlášť
  v každé instanci funkce; při více instancích naráz může skutečný strop být vyšší. Proto nastav
  limit útraty i přímo u OpenAI a ElevenLabs.

Ceny a limity jsou z dokumentace k 6. 12. 2026, před nasazením je ověř.

## 2. Pojistky proti otevřenému nasazení

- Backend na Vercelu (pozná podle `VERCEL_ENV` = `production` nebo `preview`) a na Railway
  (`RAILWAY_ENVIRONMENT_ID`) **odmítne start** bez `SESSION_TOKEN_SECRET` a `ALLOWED_ORIGINS`.
- `AI_MODE=live` bez `SESSION_TOKEN_SECRET` a bez klíčů vybraných poskytovatelů nenastartuje.
- Web na Vercelu bez `WEB_ACCESS_PASSWORD` vrací na všechno **503**. `/api/token` vydá token jen
  za heslem webu, takže backend není veřejný placený endpoint (PRD 5).
- `/status` a `/firmware` backendu chtějí token `admin`, který si podepisuje jen server webu.

## 3. Klíče a hlas (jen pro `AI_MODE=live`)

Nic z tohoto nepatří do repozitáře ani do chatu; hodnoty vkládej jen do Vercelu (Sensitive).

1. **OpenAI:** v platform.openai.com založ projekt jen pro morče, v něm API klíč, a nastav
   rozpočet / limit útraty projektu. Klíč → `OPENAI_API_KEY`.
2. **ElevenLabs:** API klíč → `ELEVENLABS_API_KEY`. V nastavení účtu (Terms and privacy →
   Data use) vypni použití dat ke zlepšování modelů.
3. **Hlas ElevenLabs → `TTS_VOICE` (zatím nepovinné):** bez `TTS_VOICE` backend mluví
   výchozím (premade) hlasem **Jessica** (`cgSgspJ2msm6clMCkdW9`) a při startu to zapíše do
   logu jako varování (`tts_temporary_voice`). Výchozí hlasy ElevenLabs ale **končí
   31. 12. 2026** a mají je jen účty založené před březnem 2026; na novějším účtu skončí
   výměna chybou `tts_failed` (HTTP 4xx). Jiný výchozí hlas: `TTS_VOICE` = Sarah
   (`EXAVITQu4vr4xnSDxMaL`) nebo Lily (`pFZP5JQG7iQjIQuC4Bku`). Trvale: hlasy z Voice Library
   nejdou na Free tarifu přes API, takže vytvoř vlastní hlas ve **Voice Design** (na Free
   3 sloty), například popisem „veselé roztomilé morče, vysoký dětský hlas, česky“, a jeho
   **Voice ID** dej do `TTS_VOICE`.

Výchozí poskytovatelé a modely (vše jde změnit proměnnými, viz `.env.example`):

| Krok | Výchozí | Alternativa |
| --- | --- | --- |
| Přepis | `STT_PROVIDER=elevenlabs`, `scribe_v3` | `openai`, `gpt-transcribe` (čeština v dokumentaci neuvedená) |
| Odpověď | `openai`, `LLM_MODEL=gpt-6-luna`, `LLM_REASONING_EFFORT=none`, zrychlený režim (2× cena; vypne ho `LLM_FAST_MODE=false`) | `gpt-6.1-terra` (dražší) |
| Hlas | `TTS_PROVIDER=elevenlabs`, `eleven_flash_v2_5`, hlas Jessica do 31. 12. 2026, pak `TTS_VOICE` povinné | `openai`, `gpt-4o-mini-tts`, hlas `marin` (OpenAI ho vypíná 6. 1. 2027) |

Jen OpenAI (bez ElevenLabs): `STT_PROVIDER=openai`, `TTS_PROVIDER=openai`.

## 4. Vercel krok za krokem

Tajemství tokenů vygeneruj lokálně a ulož si ho (stejná hodnota pro oba projekty):

```bash
openssl rand -base64 48
```

### 4.1 Backend

1. Vercel → Add New → Project → importuj repozitář `GuineAIPig`.
2. **Root Directory: `apps/backend`**, Framework Preset: Other. Nech zapnuté „Include files
   outside the root directory in the Build Step“ (výchozí). Install, build, region `fra1`,
   délku funkce 300 s a přepisy `/ws`, `/healthz`, `/status`, `/firmware` → `/api/ws` nastavuje
   `apps/backend/vercel.json`; Node.js 22 bere Vercel z `engines` v `apps/backend/package.json`
   (novější výchozí verze by instalaci kvůli `engine-strict` shodila).
3. Settings → Functions: **Fluid compute zapnuté** (u nových projektů výchozí; bez něj
   WebSockety nefungují).
4. Environment Variables (Production):

   | Proměnná | Hodnota |
   | --- | --- |
   | `SESSION_TOKEN_SECRET` | tajemství výše (Sensitive) |
   | `ALLOWED_ORIGINS` | zatím `https://example.invalid`, po kroku 4.2 adresa webu |
   | `AI_MODE` | `mock` pro první zkoušku, pak `live` |
   | `DAILY_EXCHANGE_LIMIT` | na začátek třeba `50` |
   | `OPENAI_API_KEY`, `ELEVENLABS_API_KEY` | až pro `live` (Sensitive) |
   | `TTS_VOICE` | volitelné do 31. 12. 2026 (výchozí hlas Jessica), pak ID vlastního hlasu |

5. Deploy. Ověř `https://<backend>.vercel.app/healthz`: `"status":"ok"`, `"authRequired":true`.

### 4.2 Web

1. Znovu Add New → Project → stejný repozitář, **Root Directory: `apps/web`** (Next.js).
2. Environment Variables (Production): `BACKEND_WS_URL` = `wss://<backend>.vercel.app/ws`,
   `SESSION_TOKEN_SECRET` (stejné), `WEB_ACCESS_PASSWORD` (Sensitive).
3. Deploy. Produkční adresu `https://<web>.vercel.app` dej do `ALLOWED_ORIGINS` backendu
   a backend znovu nasaď (Redeploy).

Používej **produkční adresy** (`*.vercel.app` projektu). Preview adresy chrání Vercel
Authentication (Deployment Protection) a backend by je navíc odmítl kvůli `ALLOWED_ORIGINS`.
Commitujeme jen do `main`, takže každý push nasadí produkci obou projektů.

### 4.3 Databáze pro nastavení hraček, rychlost odpovědí a potvrzení firmwaru (Neon)

Bez ní všechno funguje, jen backend po chvíli nečinnosti zapomene nastavení hraček, naměřené časy odpovědí a kterou verzi
firmwaru jsi v administraci potvrdil. Bezplatný tarif Neonu stačí: jde o pár řádků a pár dotazů denně.

1. Vercel → projekt **backendu** → **Storage** → **Create Database** → **Neon** → region
   Frankfurt, tarif Free → **Connect** k projektu backendu (Production). Vercel sám doplní
   proměnnou `DATABASE_URL`; nikam ji nekopíruj, je v ní heslo.
2. **Deployments** → poslední nasazení → **Redeploy**. Tabulku si backend vytvoří sám.
3. `/admin` → část **Firmware**: varování o chybějící databázi zmizelo.

## 5. Ověření (podmínka fáze 1)

1. `https://<web>.vercel.app/admin`: prohlížeč chce heslo; backend „online“, režim MOCK,
   úsporný režim „odpojit po 120 s bez výměny“, obnova „po 200 s“.
2. `/simulator` → **Zapnout**: spojení `connected`, žlutý pruh MOCK. Po 2 minutách bez výměny
   `standby`; wake-up slovo nebo tlačítko se znovu připojí.
3. **Poslat testovací tón**: přepis, odpověď, pískání a latence.
4. **Mluvit**: prohlížeč se zeptá na mikrofon; řekni něco, **Domluvil jsem**, ozve se odpověď.
5. Během odpovědi **Stop**: zvuk hned skončí.
6. Pro skutečnou AI nastav na backendu `AI_MODE=live` a klíče (`TTS_VOICE` volitelně), Redeploy, a zopakuj
   body 2–5. V `/admin` jsou vidět modely (`elevenlabs:scribe_v3` …).
7. Výsledek zapiš do `docs/STATUS.md` (co se skutečně ověřilo, prohlížeč, zařízení).

Na Vercelu může nové spojení skončit v jiné instanci: krátkodobý kontext konverzace (5 minut)
a `/status` jsou pro každou instanci zvlášť.

## 6. Alternativa: backend na Railway

Railway nechává WebSocket otevřený bez limitu délky, úsporný režim je tam ve výchozím stavu
vypnutý. Platí se podle spotřeby. Konfigurace přes Infrastructure as Code (`.railway/railway.ts`);
`railway.json` / `railway.toml` jsou zastaralé. Dokumentace:
<https://docs.railway.com/infrastructure-as-code>.

1. Nainstaluj Railway CLI (5.42.1 nebo novější) a přihlas se: `railway login`.
2. V kořeni repozitáře: `npm ci`, potom `railway link` a vyber (nebo vytvoř) prázdný projekt.
3. `railway config plan` a **přečti plán**: má vytvořit jen službu `backend` (větev `main`,
   build, start, healthcheck `/healthz`, watch paths, proměnné). Nesmí nic mazat.
4. `railway config apply`.
5. V Railway nastav proměnné jako v tabulce 4.1 (`SESSION_TOKEN_SECRET` jako *sealed*).
   Proměnné AI a klíče IaC jen zachovává (`preserve()`), nastavuje se v Railway.
6. Settings → Networking → **Generate Domain**; `BACKEND_WS_URL` webu je pak
   `wss://<backend>.up.railway.app/ws`.
7. Ověř `/healthz` jako v 4.1.

Neověřené chování: `preserve()` u proměnné, která v Railway ještě neexistuje. Pokud plán
v kroku 3 hlásí chybu, dočasně odeber řádky s `preserve()`, proveď apply, nastav proměnné
v Railway, vrať řádky zpět a ověř, že `railway config plan` nehlásí žádné změny.

## Změna tajemství a klíčů

Nové `SESSION_TOKEN_SECRET` nastav v obou projektech a obojí znovu nasaď; platné tokeny
(max. 10 minut) přestanou fungovat a simulátor si vezme nové. Uniklý API klíč hned zneplatni
u poskytovatele, vytvoř nový a nastav ho jen na backendu.

## Vypnutí

Vercel: Settings → Delete Project (u obou projektů). Railway: smaž službu `backend` nebo celý
projekt. Pokud zůstane `.railway/railway.ts`, další `railway config apply` by službu vytvořil
znovu. Klíče u poskytovatelů zneplatni.
