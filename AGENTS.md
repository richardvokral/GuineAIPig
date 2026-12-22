# Instrukce pro AI coding agenty

Projekt: **AI veverka** (dřív AI morče, viz PRD 1) — interaktivní plyšová hračka s českou hlasovou konverzací.
Platí pro Codex, Claude Code i jiné agenty. Vlastník: Richard.

## Než začneš

1. Přečti `PRD.md` (požadavky), `docs/STATUS.md` (kde práce skončila) a `docs/DECISIONS.md` (co už je rozhodnuto).
2. Pokračuj tam, kde `docs/STATUS.md` uvádí další krok. Nezačínej jinou fázi, než je aktuální.
3. Když PRD a stav nestačí k rozhodnutí, zvol nejjednodušší vratné řešení a zapiš ho do `docs/DECISIONS.md`.

## Git

- **Commituj vždy přímo do `main`.** Žádné feature větve, žádné pull requesty.
- Malé commity po jednom logickém kroku. Zpráva commitu říká, co se změnilo a proč.
- Před commitem spusť build, typovou kontrolu a testy pro dotčenou část. Rozbitý `main` necommituj.
- Po commitu hned `git push origin main`. Když push selže kvůli novým změnám, udělej `git pull --rebase` a zkus to znovu. Nikdy nepoužívej force push.
- Repozitář je **veřejný**: žádné API klíče, tokeny, hesla, SSID, soukromé hlasové nahrávky ani osobní údaje. Tajemství patří do proměnných prostředí; do repozitáře jen `.env.example` bez hodnot.

## Ukládání postupu

Po každém bloku práce, nejpozději před koncem session, aktualizuj `docs/STATUS.md` a commitni ho spolu s kódem:

- co je hotové a čím je to ověřené (test, CI, ruční zkouška),
- co je jen mock nebo simulace,
- co je blokované hardwarem nebo rozhodnutím Richarda,
- přesný další krok, aby mohl navázat jiný agent bez kontextu.

Rozhodnutí s dopadem na architekturu, stack nebo náklady zapiš do `docs/DECISIONS.md` (datum, rozhodnutí, důvod).

## Rozsah práce

- Postupuj po fázích z PRD, oddíl 6, a podle dalšího kroku v `docs/STATUS.md`.
- Nepřidávej funkce, které PRD nechce: žádné lokální české příkazy, žádná LED, žádná databáze, dokud to PRD výslovně neuvede.
- Zásadní změnu stacku, placenou službu nebo skutečné nasazení nejdřív navrhni Richardovi a počkej na souhlas.

## Kvalita a testy

- TypeScript ve strict režimu. Verze závislostí a ESP-IDF připnuté.
- Testy a CI musí běžet bez placených API, bez mikrofonu a bez ESP32. Mock režim je výchozí a je zřetelně oddělený od skutečných AI volání.
- Testuj i chybové cesty: neplatná zpráva, timeout, překročení limitu, zrušení odpovědi, výpadek spojení a reconnect.
- Protokol nejdřív zdokumentuj v `packages/protocol/`, potom implementuj. Změna protokolu znamená zvýšení verze a úpravu fixtures.

## Poctivost o stavu

- Netvrď, že něco funguje na hardwaru, dokud to nikdo nespustil na skutečné desce.
- Simulované wake-up slovo, simulovanou baterii a mock odpovědi vždy označ jako simulaci v kódu, v UI i ve `STATUS.md`.
- Když test neprojde nebo krok přeskočíš, napiš to do `STATUS.md`.

## Převzatý kód a zdroje

- Před převzetím kódu (XiaoZhi, ovladač ES8311, microWakeWord, modely, zvuky) ověř licenci přímo u zdroje a zapiš ji do `docs/DECISIONS.md`.
- Údaje o desce, knihovnách a limitech hostingu ověřuj v aktuální oficiální dokumentaci, ne z paměti.
- Zvuky v `assets/sounds/` jen vlastní nebo s licencí, která použití dovoluje; licenci ulož vedle souboru.

## Jazyk

- Dokumentace a komunikace s Richardem česky. Kód, identifikátory a zprávy commitů anglicky.
