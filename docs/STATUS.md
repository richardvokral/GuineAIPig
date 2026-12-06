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
  - `.env.example` bez hodnot.

## Jen mock / simulace

- **Celý backend běží jen v režimu `mock`.** Přepis je jedna z pěti předem daných vět podle délky
  nahrávky, odpověď je šablona se slovy „Tohle je zkušební odpověď“, zvuk je syntetické pískání.
  `welcome.mode = "mock"` to oznamuje klientům. `AI_MODE=live` backend zatím odmítne spustit.

## Skutečně otestováno

- Automatické testy (lokálně v cloudovém prostředí, 6. 12. 2026): protokol 82 testů, backend 54 testů
  (běžná výměna, neplatné zprávy, zprávy před `hello`, `hello` timeout, nepodporovaná verze,
  autentizace, krátká/dlouhá promluva, timeout audia i zpracování, zrušení během zpracování
  i odpovědi, souběžná výměna, chyby STT/LLM/TTS, rate limit, denní limit, ping, idle timeout,
  vypnutí serveru, kontext přes reconnect, Origin).
- Ruční smoke test backendu přes WebSocket z Node.js (mock).
- CI na GitHubu: workflow je připravený; první běh proběhne po pushi. Výsledek ověřit na stránce Actions.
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

1. Balíček `packages/client`: klient protokolu (reconnect s backoffem, ping/pong, sledování výměny).
2. `apps/web` (Next.js): `/simulator` s push-to-talk, mikrofonem, WAV souborem, přehráváním,
   tlačítkem stop, logem, latencí a simulací wake-up slova / tlačítka / výpadku spojení; `/admin`
   se stavem backendu; `/api/token` vydávající krátkodobé tokeny.
3. Mock integrační test celé cesty bez mikrofonu v CI.
4. Konfigurace nasazení (Railway, Vercel) a `docs/DEPLOYMENT.md`; nasadit až se souhlasem.
5. Skuteční AI poskytovatelé za rozhraními v `apps/backend/src/providers/` po rozhodnutí Richarda.

Úkol pro Richarda: objednat M5Stack Atom VoiceS3R (C126-ECHO).

## Historie

| Datum | Co se stalo |
| --- | --- |
| 6. 12. 2026 | Založen repozitář, PRD 0.2, instrukce pro agenty. |
| 6. 12. 2026 | Fáze 0: monorepo, protokol v1, mock backend, CI, `.env.example`. |
