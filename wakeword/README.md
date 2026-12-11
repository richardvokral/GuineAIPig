# Wake-up slova „Ahoj morče“ a „Ahoj“

Dva modely pro [microWakeWord](https://github.com/OHF-Voice/micro-wake-word) (TensorFlow Lite Micro,
stejný formát jako modely ESPHome) a skripty, kterými vznikly. Hlavní je „Ahoj morče“;
samotné „Ahoj“ je záloha (oddíl [Záložní model „Ahoj“](#záložní-model-ahoj)).

> **Stav: natrénováno jen na syntetických hlasech.** Na skutečných dětských hlasech ani na
> mikrofonu Atomu model ověřený není. Úspěch na PC není důkaz, že bude fungovat na zařízení
> (PRD: simulované rozpoznání není dokladem funkčního modelu na Atomu).

| Soubor | Co dělá |
| --- | --- |
| `models/ahoj_morce.tflite`, `models/ahoj_morce.json` | Model „Ahoj morče“ a manifest (formát ESPHome v2: práh, okno, velikost paměti) |
| `models/ahoj.tflite`, `models/ahoj.json` | Záložní model „Ahoj“ a manifest |
| `listen.py` | Poslouchá mikrofon PC a hlásí detekce |
| `evaluate.py` | Měří chybovost na testovacích datech |
| `check_model.py`, `fixtures/` | Rychlá kontrola obou modelů v CI na čtyřech syntetických nahrávkách (Piper, CC0) |
| `phrases.py` | Věty a hlasy pro generování vzorků (sada pro každé slovo) |
| `generate_samples.py` | Syntetické vzorky: Piper (lokálně) a OpenAI TTS (placené) |
| `prepare_features.py` | Augmentace a spektrogramy pro trénink |
| `download.sh` | Stažení dat pro trénink |
| `train.py` | Trénink microWakeWord (architektura mixednet) |

## Vyzkoušení na PC

Potřeba Python 3.12–3.14 a mikrofon. Knihovna pymicro-wakeword má hotové balíčky pro
Windows x64, macOS 15+ a Linux s glibc 2.35+ (Ubuntu 22.04+). Na Linuxu je navíc potřeba
PortAudio (`sudo apt install libportaudio2`).

Příkazy se píšou do terminálu (Windows: PowerShell nebo Příkazový řádek), **ne do Pythonu**.
Když řádek začíná `>>>`, běží Python a hlásí `invalid syntax`; ukončí ho `exit()`.

Windows (PowerShell), ve složce `wakeword` staženého repozitáře:

```powershell
py --version                    # musí být 3.12 nebo novější
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python listen.py
```

macOS, Linux:

```sh
cd wakeword
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python listen.py
```

Na začátku se vypíše název mikrofonu. Dole se pak pořád přepisuje řádek:

```
hlasitost 0.035 [##############      ]  p=0.02 [                    ]
```

- **hlasitost** reaguje na jakýkoli zvuk. Když při mluvení zůstává kolem 0,000, mikrofon nic
  neposílá, viz níže.
- **p** je pravděpodobnost, že zaznělo „Ahoj morče“. U jiné řeči má zůstat u nuly.
- Záložní model „Ahoj“ se zkouší stejně, jen s `--config models/ahoj.json` na konci příkazu.
- Po „Ahoj morče“ se vypíše `DETEKCE #n`. Když p vyskočí aspoň na 0,5, ale detekce nenastane,
  vypíše se `skoro, ale ne` s nejvyšší hodnotou.

Řekni „Ahoj morče“ normálně, ze vzdálenosti jako k hračce. `--quiet` vypne průběžný řádek.

**Když se hlasitost nehýbe:**

1. Ve Windows: Nastavení → Ochrana osobních údajů (a zabezpečení) → Mikrofon → zapnout
   přístup k mikrofonu i „povolit desktopovým aplikacím“.
2. `.venv\Scripts\python listen.py --test-mic` a během testu nahlas mluvit. Vyzkouší každý
   vstup 1,5 s přes všechna zvuková rozhraní Windows (MME, DirectSound, WASAPI, WDM-KS) a ukáže
   hlasitost. Vestavěné mikrofony notebooků (třeba Intel Smart Sound) často fungují jen přes
   některé z nich.
3. Spustit s číslem toho, který slyšel, např. `.venv\Scripts\python listen.py --device 5`.
   Zařízení, které neumí 16 kHz, skript převzorkuje sám (vypíše „převzorkováno z … Hz“).

Práh jde zkusmo změnit bez přetrénování: `--cutoff 0.9` spouští ochotněji (výchozí je
0,97), `--window 10` méně. Na zařízení platí hodnoty z `models/ahoj_morce.json`.

Hotovou nahrávku (WAV 16 kHz, mono, 16 bit, s chvílí ticha před slovem i po něm) jde
otestovat i bez mikrofonu (na macOS a Linuxu `.venv/bin/python`):

```sh
.venv\Scripts\python -m pymicro_wakeword --config models/ahoj_morce.json nahravka.wav
```

## Naměřené výsledky

Měřeno 6. 12. 2026 skriptem `evaluate.py` (pymicro-wakeword 2.5.0, stejný model i výpočet
jako `listen.py`) jen na datech, která model při tréninku neviděl. Nastavení z manifestu:
práh 0,97, okno 7 inferencí (210 ms).

| Test | Data | Výsledek |
| --- | --- | --- |
| „Ahoj morče“ se nespustí | 72 nahrávek od 3 vyhrazených hlasů OpenAI | 1× (1,4 %) |
| Totéž s hlukem na pozadí | stejné nahrávky + AudioSet, odstup 5 dB | 2× (2,8 %) |
| Podobná věta spustí | 102 vět (34 frází × 3 hlasy) | 3× (2,9 %): 2× „Malé morče spí“, 1× „Ahoj, můžeš mi pomoct?“ |
| Falešné spuštění v souvislé řeči | 2,45 h čtené češtiny (FLEURS test) | 0× (s 95% jistotou méně než 1,2 za hodinu) |

Nespuštěné „Ahoj, morče!“ bylo pomalé, s pauzou (1,95 s). Celá tabulka pro jiné prahy
a okna se vypíše při spuštění `evaluate.py` (`--out` ji uloží jako JSON).

Vestavěný test microWakeWord je přísnější: hodnotí jednotlivé inference bez okna, nahrávky
mají silný hluk (odstup −5 až 10 dB) a ozvěnu místnosti a falešná spuštění počítá na 7,75 h
hluku večírku a české řeči. Při prahu 0,90 se nespustilo 9,7 % nahrávek a falešně spustil
0,26× za hodinu.

## Záložní model „Ahoj“

Natrénovaný 11. 12. 2026 stejným postupem a na stejných datech, jen s jinými větami
(`phrases.py`, sada `ahoj`): 2 400 syntetických „Ahoj“ (Piper a 10 hlasů OpenAI), negativa
jsou slova podobná zvukem („Aha“, „Ach jo“, „Pokoj“, „Nápoj“, „Čau“ …), ne pozdravy.
**Spouští ho záměrně každé „Ahoj …“**, tedy i „Ahoj mami“ a „Ahoj morče“. Proto je to
záloha: v domácnosti, kde se lidé zdraví, se morče ozve i tehdy, když nikdo nemluví na něj.

Měřeno `evaluate.py` jako výše (72 „Ahoj“ od 3 vyhrazených hlasů, 102 podobných slov,
2,45 h čtené češtiny), okno 10 inferencí:

| Práh | „Ahoj“ se nespustí | Totéž s hlukem 5 dB | Podobné slovo spustí | Falešná spuštění za hodinu řeči |
| --- | --- | --- | --- | --- |
| 0,90 (manifest) | 4,2 % | 11,1 % | 0 % | 0,41 (1× za 2,45 h) |
| 0,80 (výchozí na desce) | 2,8 % | 9,7 % | 1,0 % | 0,82 (2×) |
| 0,70 | 2,8 % | 8,3 % | 1,0 % | 1,23 (3×) |

Model „Ahoj morče“ měl na stejné řeči 0 falešných spuštění; krátké slovo je podle
očekávání horší. Čtená řeč navíc „ahoj“ skoro neobsahuje, v běžném hovoru bude spuštění víc.
Vestavěný přísnější test microWakeWord (silný hluk a ozvěna): práh 0,90 → 16,7 % nespuštěno,
0,77 falešného spuštění za hodinu. Skutečným hlasem ani na desce **nevyzkoušeno**.

Na PC: `listen.py --config models/ahoj.json`. Na desce: klíč `wake_word` v NVS
(`docs/FIRST_FLASH.md`, oddíl 8).

## Omezení

- Hlasy jsou jen syntetické: 3 české hlasy Piper (2 mluvčí) a 10 hlasů OpenAI, které česky
  mluví s různou výslovností. Skutečné děti, nadšený křik ani šeptání pokryté nejsou.
- Test falešných spuštění je na čtené češtině (FLEURS) a na podobných větách. Televize, hudba
  v pokoji a hra dětí změřené nejsou.
- Na Atomu záleží na mikrofonu, zesílení a hluku krytu; prahy se musí doladit na desce (fáze 4).
- Model vidí asi posledních 1,4 s zvuku. Hodně pomalé „Ahoj morče“ může mít oříznutý začátek.
- Věty, ve kterých „morče“ následuje po samohlásce („Malé morče spí“), ho občas spustí.
- Další zlepšení: nahrávky skutečných hlasů (jen lokálně, nikdy do repozitáře) a nový trénink.

## Jak modely vznikly (reprodukce)

Trénink běží na Linuxu, na CPU (4 jádra) trvá asi 45 minut. Data a prostředí zaberou
asi 35 GB a patří mimo repozitář, do adresáře v proměnné `W`.

```sh
python3.12 -m venv $W/.venv && source $W/.venv/bin/activate
pip install -r requirements-train.txt
git clone https://github.com/OHF-Voice/micro-wake-word $W/micro-wake-word
git -C $W/micro-wake-word checkout 4665173cd35f1cff9a61e06fc427f124766c488e
export PYTHONPATH=$W/micro-wake-word
```

Postup je pro „Ahoj morče“. Model „Ahoj“ vznikl stejně s vlastním pracovním adresářem
(příznaky a `trained/` se jinak přepíšou; stažená data jdou sdílet odkazem), s
`generate_samples.py --word ahoj --openai-per-voice 60` (1 074 požadavků) a s manifestem
`models/ahoj.json`.

1. **Hlasy Piper** `cs_CZ-jirka-low`, `cs_CZ-jirka-medium`, `cs_CZ-kasandra-medium`
   (`.onnx` a `.json` z `rhasspy/piper-voices` na Hugging Face) do `$W/voices`.
2. **Vzorky**: `python generate_samples.py --out $W/samples --piper-voices $W/voices --openai`
   (klíč v `OPENAI_API_KEY`; 834 požadavků na `gpt-4o-mini-tts`, méně než 1 USD).
   Hlasy `ballad`, `cedar` a `marin` jsou jen v testu, model je při tréninku neslyší.
3. **Data**: `./download.sh $W/data` (asi 27 GB po rozbalení):

   | Cesta | Zdroj |
   | --- | --- |
   | `neg/{speech,dinner_party,dinner_party_eval,no_speech}` | Hotové negativní spektrogramy z `kahrendt/microwakeword` (Hugging Face), rozbalené |
   | `raw/fma/` | `mchl914/fma_xsmall` (hudba na pozadí) |
   | `raw/audioset_00.parquet` | `agkphysics/AudioSet`, první soubor `bal_train` (zvuky na pozadí) |
   | `raw/fleurs/{dev,test}/` | `google/fleurs`, `cs_cz` (česká řeč) |

   Impulzní odezvy místností (`davidscripka/MIT_environmental_impulse_responses`) stáhne
   další krok sám.
4. **Spektrogramy**: `python prepare_features.py --work $W --samples $W/samples`
5. **Trénink**: `python train.py --work $W --negatives $W/data/neg`
   → `$W/trained/tflite_stream_state_internal_quant/stream_state_internal_quant.tflite`
6. **Měření**: zkopírovat model do `models/ahoj_morce.tflite`, potom
   `python evaluate.py --config models/ahoj_morce.json --samples $W/samples --ambient $W/audio/fleurs_test --noise $W/audio/audioset_16k`
   a doporučený práh a okno zapsat do manifestu.

## Licence

| Část | Licence | Poznámka |
| --- | --- | --- |
| microWakeWord (trénink) | Apache-2.0 | Kód se nepřebírá, jen se spouští |
| pymicro-wakeword, pymicro-features (běh na PC) | Apache-2.0 | |
| Negativní spektrogramy `kahrendt/microwakeword` | **CC BY-NC 4.0** | Model proto jen pro **nekomerční** osobní použití |
| FLEURS (česká řeč) | CC BY 4.0 | |
| AudioSet (`agkphysics/AudioSet`) | CC BY 4.0 | |
| FMA xsmall (`mchl914/fma_xsmall`) | MIT (dataset) | |
| MIT Environmental Impulse Responses | neuvedena | Jen augmentace, nahrávky se nešíří |
| Hlasy Piper `jirka` / `kasandra` | CC0 / CC BY 4.0 (Ondřej Šimek) | Piper je GPL-3.0, použitý jen jako nástroj |
| Hlasy OpenAI | Podmínky OpenAI | Vygenerované vzorky se do repozitáře nedávají |

Do repozitáře patří jen skripty, model a manifest. Vzorky, data a nahrávky hlasů ne.
