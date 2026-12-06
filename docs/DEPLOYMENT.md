# Nasazení

> **Stav:** připraveno, **nenasazeno**. Skutečné nasazení spouští Richard (nebo agent s jeho
> výslovným souhlasem). Postup níže nikdo zatím neprošel naostro; `railway config plan` ani
> build na Vercelu neběžely, protože k tomu je potřeba účet.

## Přehled

| Část | Kde | Konfigurace v repozitáři |
| --- | --- | --- |
| Backend (`apps/backend`), WebSocket `/ws`, `/healthz` | Railway, služba `backend`, region Amsterdam | `.railway/railway.ts` |
| Web (`apps/web`): `/simulator`, `/admin`, `/api/token` | Vercel, Root Directory `apps/web` | `apps/web/vercel.json`, `engines` v `apps/web/package.json` |

Obě části běží zatím jen v režimu **mock** (žádné AI, žádné náklady za AI). Platí se jen hosting:
Railway účtuje podle spotřeby, Vercel má bezplatný Hobby tarif pro osobní projekty. Aktuální
ceníky ověř před nasazením.

## Pojistky v kódu

- Backend na Railway (pozná podle `RAILWAY_ENVIRONMENT_ID`) **odmítne start** bez
  `SESSION_TOKEN_SECRET` a `ALLOWED_ORIGINS`. Healthcheck pak selže a nasazení se neaktivuje.
- Web na Vercelu (pozná podle `VERCEL_ENV`) bez `WEB_ACCESS_PASSWORD` vrací na všechno **503**.
  Nasazený web tedy nikdy není otevřený bez hesla.
- `/api/token` s tajemstvím vydá token jen tehdy, když je nastavené heslo webu.

## Tajemství a proměnné

Nic z tohoto nepatří do repozitáře ani do chatu. Tajemství vygeneruj lokálně:

```bash
openssl rand -base64 48
```

| Proměnná | Railway (backend) | Vercel (web) | Poznámka |
| --- | --- | --- | --- |
| `SESSION_TOKEN_SECRET` | ano, jako *sealed* | ano, *Sensitive* | **Stejná hodnota** na obou místech, min. 32 znaků. |
| `ALLOWED_ORIGINS` | `https://<projekt>.vercel.app` | – | Přesná shoda, bez lomítka na konci. Více hodnot oddělit čárkou. |
| `WEB_ACCESS_PASSWORD` | – | ano, *Sensitive* | Heslo na celý web; uživatelské jméno libovolné. |
| `BACKEND_WS_URL` | – | `wss://<backend>.up.railway.app/ws` | Adresa z Railway → Settings → Networking. |
| `AI_MODE` a limity | z `.railway/railway.ts` | – | Výchozí `mock`, denní limit 200 výměn, 10 za minutu, promluva 15 s, odpověď 30 s. |

`PORT` nastavuje Railway sám; backend na něm poslouchá.

## 1. Backend na Railway

Railway nově konfiguruje projekty přes Infrastructure as Code (`.railway/railway.ts`).
Starší `railway.json` / `railway.toml` jsou zastaralé a nové služby je už nepodporují.
Dokumentace: <https://docs.railway.com/infrastructure-as-code>.

1. Nainstaluj Railway CLI (verze 5.42.1 nebo novější) podle
   <https://docs.railway.com/cli#installing-the-cli> a přihlas se: `railway login`.
2. V kořeni repozitáře: `npm ci`, potom `railway link` a vyber (nebo vytvoř) prázdný projekt.
3. `railway config plan` a **přečti plán**. Má vytvořit jen službu `backend` z GitHub repozitáře
   (větev `main`) s build příkazem, start příkazem, healthcheckem `/healthz`, watch paths
   a proměnnými. Nesmí nic mazat.
4. `railway config apply`.
5. V Railway u služby `backend` nastav proměnné `SESSION_TOKEN_SECRET` (sealed) a
   `ALLOWED_ORIGINS` (doplníš po kroku 2. části Vercel; do té doby tam dej dočasně
   `https://example.invalid`). První nasazení bez nich podle očekávání selže.
6. Settings → Networking → **Generate Domain**. Výsledná adresa je `BACKEND_WS_URL` pro web
   (`wss://…/ws`).
7. Ověř: `https://<backend>.up.railway.app/healthz` vrací `"status":"ok"`, `"mode":"mock"`
   a `"authRequired":true`.
   `https://<backend>.up.railway.app/status` bez tokenu vrací 401; spotřebu a limity ukáže
   `/admin` na webu (podepisuje si token sám).

Neověřené chování: `preserve()` u proměnné, která v Railway ještě neexistuje. Pokud plán v kroku 3
hlásí chybu, dočasně odeber řádky `SESSION_TOKEN_SECRET` a `ALLOWED_ORIGINS` z
`.railway/railway.ts`, proveď apply, nastav proměnné v Railway, vrať řádky zpět a ověř, že
`railway config plan` nehlásí žádné změny.

Co dělá konfigurace:

- Railpack nainstaluje celé monorepo (`npm ci`), Node.js 22 bere z `engines` v `package.json`.
- Build: `npm run build:packages && npm run build -w @guineaipig/backend`.
- Start: `npm run start -w @guineaipig/backend` (`node dist/main.js`).
- Nové nasazení jen při změně backendu, protokolu, závislostí nebo `.railway/`.
- Při pádu restart (max. 5 pokusů). Railway WebSocket spojení neukončuje; klient přesto pinguje
  a umí reconnect.

## 2. Web na Vercelu

Dokumentace: <https://vercel.com/docs/monorepos>.

1. Vercel → Add New → Project → importuj repozitář `GuineAIPig`.
2. **Root Directory: `apps/web`** (Framework Preset: Next.js se zvolí sám). Nech zapnuté
   „Include files outside the root directory in the Build Step“ (výchozí).
3. Install a build příkazy nastavuje `apps/web/vercel.json` (instalace a build z kořene monorepa,
   nejdřív sdílené balíčky). Node.js 22 bere Vercel z `engines` v `apps/web/package.json`;
   bez toho by použil novější verzi a instalace by kvůli `engine-strict` selhala.
4. Environment Variables (Production): `BACKEND_WS_URL`, `SESSION_TOKEN_SECRET`,
   `WEB_ACCESS_PASSWORD`.
5. Deploy. Produkční adresu (`https://<projekt>.vercel.app`) dej do `ALLOWED_ORIGINS` na Railway
   a backend znovu nasaď (Redeploy).

Commitujeme jen do `main`, takže každý push nasadí produkci. Preview adresy jiných větví by
backend kvůli `ALLOWED_ORIGINS` odmítl.

## 3. Ověření (podmínka fáze 1)

1. Otevři `https://<projekt>.vercel.app/admin`: prohlížeč chce heslo; backend je „online“, režim MOCK.
2. `/simulator` → **Zapnout**: spojení `connected`, žlutý pruh MOCK.
3. **Poslat testovací tón**: v konverzaci přepis, odpověď, pískání a latence.
4. **Mluvit**: prohlížeč se zeptá na mikrofon; řekni něco, **Domluvil jsem**, ozve se odpověď.
5. Během odpovědi **Stop**: zvuk hned skončí.
6. Výsledek zapiš do `docs/STATUS.md` (co se skutečně ověřilo, prohlížeč, zařízení).

## Změna tajemství

Vygeneruj nové `SESSION_TOKEN_SECRET`, nastav ho v Railway i ve Vercelu a obě služby znovu nasaď.
Platné tokeny (max. 10 minut) přestanou fungovat; simulátor si při reconnectu vezme nový.

## Vypnutí

Railway: smaž službu `backend` (nebo celý projekt). Vercel: Settings → Delete Project.
Pokud zůstane `.railway/railway.ts`, další `railway config apply` by službu vytvořil znovu.
