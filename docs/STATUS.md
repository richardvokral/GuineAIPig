# Stav projektu

**Poslední aktualizace:** 6. 12. 2026  
**Aktuální fáze:** 1 — Virtuální morče (rozpracováno). Fáze 0 hotová v kódu; objednávka hardwaru čeká na Richarda.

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
- **Fáze 1 (rozpracováno):**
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

## Jen mock / simulace

- **Celý backend běží jen v režimu `mock`.** Simulátor to ukazuje žlutým pruhem „MOCK režim“.
  Přepis je jedna z pěti předem daných vět podle délky nahrávky, odpověď je šablona se slovy
  „Tohle je zkušební odpověď“, zvuk je syntetické pískání.
- V simulátoru jsou wake-up slovo, tlačítko zařízení, výpadek spojení a lokální zvuky jen
  simulace (označené „SIMULACE“). Lokální zvuky jsou syntetizované v kódu.
  `welcome.mode = "mock"` to oznamuje klientům. `AI_MODE=live` backend zatím odmítne spustit.

## Skutečně otestováno

- Automatické testy (lokálně v cloudovém prostředí, 6. 12. 2026): protokol 82, klient 19, backend 54,
  web 22, integrace 6, e2e v Chromiu 4. Backend testy pokrývají
  (běžná výměna, neplatné zprávy, zprávy před `hello`, `hello` timeout, nepodporovaná verze,
  autentizace, krátká/dlouhá promluva, timeout audia i zpracování, zrušení během zpracování
  i odpovědi, souběžná výměna, chyby STT/LLM/TTS, rate limit, denní limit, ping, idle timeout,
  vypnutí serveru, kontext přes reconnect, Origin).
- Ruční smoke test backendu přes WebSocket z Node.js (mock).
- CI na GitHubu: běh pro commit fáze 0 (58850a4) prošel. Job e2e je nový; výsledek ověřit v Actions.
- Simulátor ručně v headless Chromiu s falešným mikrofonem: připojení, testovací tón, push-to-talk,
  stav „Mluví“, výpadek a reconnect, bez chyb v konzoli. **Se skutečným mikrofonem a reproduktorem
  zatím nikdo nezkoušel.**
- Nic na hardwaru. Žádné skutečné AI volání.

## Blokováno

| Co | Čím |
| --- | --- |
| Zkouška mikrofonu, reproduktoru a AEC | Hardware není objednaný ani doručený |
| České wake-up slovo na zařízení | Hardware; natrénovaný model |
| Skutečná AI konverzace (`AI_MODE=live`) | Výběr poskytovatele STT / LLM / TTS a API klíče (rozhodnutí Richarda) |
| Nasazení na Railway a Vercel | Souhlas Richarda |

## Další krok

Fáze 1 podle PRD, oddíl 6:

1. Konfigurace nasazení (Railway, Vercel) a `docs/DEPLOYMENT.md`; nasadit až se souhlasem.
2. Skuteční AI poskytovatelé za rozhraními v `apps/backend/src/providers/` po rozhodnutí Richarda.
3. Ověřit simulátor se skutečným mikrofonem v prohlížeči (Richard, po nasazení na HTTPS).

Úkol pro Richarda: objednat M5Stack Atom VoiceS3R (C126-ECHO).

## Historie

| Datum | Co se stalo |
| --- | --- |
| 6. 12. 2026 | Založen repozitář, PRD 0.2, instrukce pro agenty. |
| 6. 12. 2026 | Fáze 0: monorepo, protokol v1, mock backend, CI, `.env.example`. |
| 6. 12. 2026 | Fáze 1: klient protokolu, webový simulátor, administrace, integrační a e2e testy (mock). |
