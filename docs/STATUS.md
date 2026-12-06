# Stav projektu

**Poslední aktualizace:** 6. 12. 2026  
**Aktuální fáze:** 0 — Bootstrap (nezačato)

## Hotovo

- PRD verze 0.2 (`PRD.md`), doplněné po kontrole dokumentace desky, knihoven a hostingu.
- Instrukce pro agenty (`AGENTS.md`, `CLAUDE.md`).
- Záznam rozhodnutí a ověřených faktů (`docs/DECISIONS.md`).

## Jen mock / simulace

- Zatím nic. Kód ještě neexistuje.

## Skutečně otestováno

- Nic. Žádný kód, žádný hardware.

## Blokováno

| Co | Čím |
| --- | --- |
| Zkouška mikrofonu, reproduktoru a AEC | Hardware není objednaný ani doručený |
| České wake-up slovo na zařízení | Hardware; natrénovaný model |
| Skutečná AI konverzace | Výběr poskytovatele STT / LLM / TTS a API klíče |
| Nasazení na Railway a Vercel | Souhlas Richarda |

## Další krok

Fáze 0 podle PRD, oddíl 6:

1. Založit monorepo (`apps/backend`, `apps/web`, `packages/protocol`), připnout verze.
2. Popsat protokol v1 v `packages/protocol/` včetně pořadí zpráv, limitů a timeoutů.
3. Mock backend s WebSocketem a testy chybových cest.
4. GitHub Actions: lint, typová kontrola, build, testy bez API klíčů.
5. `.env.example` bez hodnot.

Úkol pro Richarda: objednat M5Stack Atom VoiceS3R (C126-ECHO).

## Historie

| Datum | Co se stalo |
| --- | --- |
| 6. 12. 2026 | Založen repozitář, PRD 0.2, instrukce pro agenty. |
