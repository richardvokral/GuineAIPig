# Lokální zvuky morčete

Zvuky, které má zařízení ve flash a simulátor v prohlížeči (`PROTOCOL.md` 4.4). Formát:
WAV, PCM s16le, mono, 16 kHz. Seznam a délky jsou v `manifest.json`.

| Soubor | Použití |
| --- | --- |
| `squeak.wav` | Příkaz „pískej“; náhodná reakce bez sítě. |
| `squeak_long.wav` | Náhodná reakce bez sítě. |
| `purr.wav` | Příkaz „vrň“; náhodná reakce bez sítě. |
| `listening.wav` | Začátek poslechu (mikrofon zapnutý). |
| `error.wav` | Chyba výměny. |
| `offline.wav` | Bez spojení s backendem. |
| `setup.wav` | Režim nastavení Wi-Fi. |

## Původ a licence

Všechny soubory jsou **syntetické**, vygenerované skriptem `generate.mjs` v tomto adresáři
(deterministicky, bez cizích nahrávek). Licence: **CC0 1.0** (volné dílo).

Po změně skriptu soubory znovu vygeneruj: `node assets/sounds/generate.mjs`. Test
`apps/web/test/sounds.test.ts` hlídá, že odpovídají seznamu zvuků v protokolu.

Skutečné nahrávky morčat mohou syntetické zvuky později nahradit. Pak sem zapiš u každého
souboru zdroj a licenci (vlastní nahrávka, nebo licence, která dovoluje úpravy a šíření).
Žádné nahrávky lidí, zvlášť dětí.
