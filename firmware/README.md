# Firmware AI morčete (ESP32-S3, M5Stack Atom VoiceS3R)

> **Firmware NEBYL spuštěn na desce.** Nikdo ho zatím nenahrál do skutečného Atomu.
> Ověřené je jen tohle: firmware se přeloží pro ESP32-S3 (lokálně v Dockeru, v CI) a hostové
> testy jádra projdou na PC. Ovladače audia, Wi-Fi a WebSocket jsou kostry pro fázi 4,
> ověřené jen překladem. Viz [Co je ověřené a co ne](#co-je-ověřené-a-co-ne).

Fáze 3 z `PRD.md`: ESP-IDF projekt pro Atom, protokol v1 a stavový automat zařízení v C++
s hostovými testy proti sdíleným fixtures a oddělené adaptéry pro audio, síť a úložiště.

## Co tu je

| Cesta                           | Obsah                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `esp-idf-version.txt`           | **Jediné místo s verzí ESP-IDF.** Čte ji CI (`.github/workflows/ci.yml`) i návod níže.                                                                                                                                                                                                                                 |
| `CMakeLists.txt`                | Projekt ESP-IDF `guineapig`, verze aplikace v `PROJECT_VER`.                                                                                                                                                                                                                                                                   |
| `sdkconfig.defaults`            | Cíl `esp32s3`, 8 MB flash (QIO), 8 MB Octal PSRAM, vlastní tabulka oddílů, balík kořenových CA pro `wss://`.                                                                                                                                                                                                           |
| `partitions.csv` | `nvs` (0x9000), `phy_init`, dvě místa pro firmware po 3 MB (`ota_0` od 0x10000, `ota_1` od 0x310000) a `otadata` (0x610000) kvůli aktualizaci na dálku. |
| `dependencies.lock`             | Zámek správce komponent: přesné verze a hashe komponent z registru.                                                                                                                                                                                                                                                    |
| `components/guineapig_core/`    | **Jádro: čisté C++17 bez ESP-IDF.** Konstanty protokolu, kodek všech zpráv z `PROTOCOL.md` (cJSON), port `deviceStep`, `watchdogMs`, `networkEvent` a počátečního stavu, prodleva reconnectu a politika kódů zavření, klient protokolu (port `GuineaPigClient`), řadič zařízení, detektor ticha (port `SilenceDetector`) a čtení WAV. Rozhraní adaptérů v `ports.hpp`. |
| `components/guineapig_network/` | Adaptér sítě: Wi-Fi stanice a `WebSocketTransport` nad `esp_websocket_client`. **Neladěno, vyžaduje desku (fáze 4).**                                                                                                                                                                                                  |
| `components/guineapig_audio/`   | Adaptér audia: I2S (mikrofon i reproduktor přes ES8311), pin zesilovače, nastavení kodeku ES8311 přes I2C (`espressif/esp_codec_dev`). Přehrávání na desce hrálo; nastavení kodeku a mikrofon **na desce nevyzkoušené**. |
| `components/guineapig_wakeword/` | Detektor wake-up slova (microWakeWord): modely „Ahoj morče“ a záložní „Ahoj“ z `wakeword/models` vložené do firmwaru (vybírá klíč `wake_word` v NVS), TensorFlow Lite Micro a příznaky microfrontend. Zdroják detektoru nezná ESP-IDF a běží i v hostových testech. **Na desce nevyzkoušeno.** |
| `components/guineapig_radio/` | Internetové rádio: stahování streamu a dekódování MP3/AAC (`espressif/esp_audio_codec`), převod na 16 kHz mono dělá jádro (`resampler.cpp`). **Na desce nevyzkoušeno.** |
| `components/guineapig_storage/` | Nastavení v NVS (Wi-Fi, adresa backendu, token). **Neladěno, vyžaduje desku (fáze 4).**                                                                                                                                                                                                                                |
| `main/`                         | `app_main`: zapojení jádra a adaptérů, jedna smyčka událostí, tlačítko, piny desky (`board.hpp`), lokální zvuky z `assets/sounds/` vložené do firmwaru, `Kconfig.projbuild` s adresou backendu a nastavením poslechu.                                                                                                |
| `host_tests/`                   | Samostatný CMake projekt bez ESP-IDF: testy jádra (doctest) proti `packages/protocol/fixtures`.                                                                                                                                                                                                                        |

### Jak to do sebe zapadá

- Jádro nezná ESP-IDF. Na síť, audio a úložiště mluví jen přes rozhraní v
  `components/guineapig_core/include/guineapig/ports.hpp` (`Transport`, `AudioPort`,
  `SettingsStore`). V hostových testech jsou za nimi falešné implementace, na desce adaptéry.
- `DeviceController` má stejnou roli jako `apps/web/lib/simulator-controller.ts`: hlásí
  automatu události a provádí jeho akce. Chování zařízení je jen ve stavovém automatu.
- Všechno běží v jedné smyčce v hlavní úloze (`main/main.cpp`). Ostatní úlohy (tlačítko,
  Wi-Fi, WebSocket, mikrofon, reproduktor) jen posílají události do fronty. Časovače
  (reconnect, ping, timeout pongu, hlídací časovač automatu) se vyhodnocují v `tick()` podle
  `nextDeadline()`, žádné vlákno navíc.
- Chování odpovídá TypeScriptu (`packages/client/src/device.ts`, `client.ts`,
  `packages/protocol/src`). Smlouvou jsou fixtures; při změně protokolu se mění nejdřív ony.

## Deska

M5Stack Atom VoiceS3R (SKU C126-ECHO) s modulem **ESP32-S3-PICO-1-N8R8**:

- **8 MB flash (Quad SPI)** a **8 MB PSRAM (Octal SPI)**.
  Zdroje: <https://docs.m5stack.com/en/core/Atom_VoiceS3R> („8MB Flash and 8MB PSRAM“,
  PSRAM „8MB Octal“) a datasheet modulu
  <https://documentation.espressif.com/esp32-s3-pico-1_datasheet_en.pdf> (v1.2, tabulka
  variant: N8R8 = 8 MB Quad SPI flash, 8 MB Octal SPI PSRAM).
- Kodek ES8311 (I2C SDA G45, SCL G0), I2S MCLK G11, BCLK G17, WS G3, data do ESP (mikrofon)
  G4, data z ESP (reproduktor) G48, zesilovač NS4150B (PA) G18, tlačítko G41.
  Zdroje: tabulka pinů na stránce M5Stack výše a konfigurace desky
  `main/boards/m5stack/atom-echos3r/config.h` ve firmwaru XiaoZhi
  (<https://github.com/78/xiaozhi-esp32>, MIT). Z XiaoZhi jsou převzaté jen údaje o pinech,
  žádný kód.

## Verze a licence

| Co                                                  | Verze                                                                       | Kde je připnutá                                    | Licence    |
| --------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------- | ---------- |
| ESP-IDF (Docker image `espressif/idf`)              | obsah `esp-idf-version.txt` (teď `v6.1.1`)                                  | `esp-idf-version.txt`                              | Apache-2.0 |
| `espressif/esp-idf-ci-action`                       | `v1.2.0`                                                                    | `.github/workflows/ci.yml`                         | MIT        |
| `espressif/cjson` (registr komponent)               | `==1.7.19~2` (cJSON 1.7.19)                                                 | `components/guineapig_core/idf_component.yml`      | MIT        |
| `espressif/esp_codec_dev` (registr komponent)        | `==1.6.2`                                                                   | `components/guineapig_audio/idf_component.yml`     | Apache-2.0 |
| `espressif/mdns` (registr komponent) | `==1.15.1` | `components/guineapig_network/idf_component.yml` | Apache-2.0 |
| `espressif/esp-tflite-micro` (registr komponent, s ním `espressif/esp-nn` 1.6.0) | `==1.4.4` | `components/guineapig_wakeword/idf_component.yml` | Apache-2.0 |
| `esphome/esp-micro-speech-features` (registr komponent) | `==1.2.3` | `components/guineapig_wakeword/idf_component.yml` | Apache-2.0 |
| `espressif/esp_audio_codec` (registr komponent) | `==2.7.0` | `components/guineapig_radio/idf_component.yml` | Espressif Modified MIT (zdarma, jen na čipech Espressif; knihovna je binární) |
| `espressif/esp_websocket_client` (registr komponent) | `==1.8.0`                                                                   | `components/guineapig_network/idf_component.yml`   | Apache-2.0 |
| doctest (jen hostové testy)                         | `v2.5.3`                                                                    | `host_tests/CMakeLists.txt` (FetchContent, Git tag) | MIT        |
| cJSON (jen hostové testy)                           | `v1.7.19`                                                                   | `host_tests/CMakeLists.txt` (FetchContent, Git tag) | MIT        |

Zdroje: <https://github.com/espressif/esp-idf/releases/tag/v6.1.1>,
<https://github.com/espressif/esp-idf-ci-action/releases/tag/v1.2.0>,
<https://components.espressif.com/components/espressif/cjson>,
<https://components.espressif.com/components/espressif/esp_websocket_client>,
<https://github.com/doctest/doctest/releases/tag/v2.5.3>,
<https://github.com/DaveGamble/cJSON/releases/tag/v1.7.19>. Licence jsou ověřené v souborech
`LICENSE` stažených zdrojů. Do repozitáře se žádná z knihoven nekopíruje; stahuje je správce
komponent ESP-IDF (`managed_components/`) a CMake FetchContent (`host_tests/build/`).

Novější ESP-IDF: změnit `esp-idf-version.txt`, přeložit, spustit hostové testy a obnovit
`dependencies.lock` (`idf.py update-dependencies`).

## Build

### Hostové testy (bez ESP-IDF a bez desky)

Potřeba: CMake ≥ 3.16, překladač C++17 (GCC nebo Clang), Git, volitelně Ninja.
Z kořene repozitáře:

```sh
cmake -S firmware/host_tests -B firmware/host_tests/build -G Ninja
cmake --build firmware/host_tests/build
ctest --test-dir firmware/host_tests/build --output-on-failure
```

Fixtures se čtou za běhu přímo z `packages/protocol/fixtures/` a zvuky z `assets/sounds/`
(cesty se do testů vloží při konfiguraci), nic se nekopíruje. Jádro se v hostovém buildu
překládá s `-fno-exceptions -fno-rtti -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Werror`,
aby se chovalo jako ve výchozím ESP-IDF.

Testy pokrývají:

- všech 9 scénářů `fixtures/device/*.json` krok po kroku (akce přesně, stav podle uvedených
  polí, nastavení automatu z pole `options` scénáře) a kontrolu, že scénáře obsahují každou
  událost a akci;
- `messages.valid.json` (dekódování, zachování známých polí, zahození neznámých, round-trip),
  `messages.invalid.json` (odmítnutí s důvodem) a klientské zprávy ze `fixtures/conversations/`;
- jednotkové testy `watchdogMs`, `networkEvent`, prodlevy reconnectu (`reconnectDelayMs`),
  politiky kódů zavření, konstant, převodů audia a lokálních zvuků;
- detektor ticha (stejné případy jako `SilenceDetector` v `apps/web/test/lib.test.ts`)
  a výpočet hlasitosti bloku (RMS);
- port testů klienta (`packages/client/test/client.test.ts`: reconnect, 4001/4002/4005/4006,
  ping a timeout pongu, zahazování audia zrušené výměny, max_length) a integrační scénáře
  řadiče s falešnými adaptéry (včetně konce promluvy tichem, poslechu bez řeči a konverzace).

### Firmware (`idf.py build`)

S nainstalovaným ESP-IDF ve verzi z `esp-idf-version.txt`:

```sh
cd firmware
idf.py set-target esp32s3   # jen poprvé
idf.py build
idf.py merge-bin            # build/merged-binary.bin pro zápis od adresy 0x0
```

Bez instalace, v oficiálním Docker image (z kořene repozitáře):

```sh
docker run --rm -v "$PWD":/project -w /project/firmware \
  espressif/idf:"$(cat firmware/esp-idf-version.txt)" \
  bash -c "idf.py set-target esp32s3 && idf.py build && idf.py merge-bin"
```

Adresa backendu se nastavuje v `idf.py menuconfig` → **GuineAIPig** → *Adresa backendu*
(`CONFIG_GUINEAPIG_BACKEND_URL`, výchozí prázdná = žádné připojení, morče reaguje jen
lokálními zvuky). Na konkrétní desce ji přepíše klíč `backend_url` v NVS. Soubor `sdkconfig`
je v `.gitignore`; adresy, SSID, hesla ani tokeny do repozitáře nepatří.

Ve stejném menu je hlasitost reproduktoru (`CONFIG_GUINEAPIG_VOLUME_LEVEL`, 0–10, výchozí 8
= 0 dB v kodeku, krok 3 dB, 0 = ticho) a zesílení mikrofonu (`CONFIG_GUINEAPIG_MIC_GAIN_DB`,
0–42 dB, výchozí 36; s 24 dB byla řeč na desce těsně nad prahem).

Hodnoty z menu jsou jen výchozí. Na konkrétní desce je přepisují klíče v NVS (`volume`,
`mic_gain_db`, `speech_thr`, `wake_word`, `wake_cutoff`, `silence_ms`, `follow_up_ms`; tabulka
v [docs/FIRST_FLASH.md](../docs/FIRST_FLASH.md), oddíl 8), takže ladění nevyžaduje nový
firmware. Klíč `volume` přepisuje i hlasový příkaz „hlasitost 8“ (`play_local_sound.volume`,
protokol 1.6.0). Čtou se jednou při startu.

Nastavení jde měnit i z mobilu: stránka na `http://morce.local` (port 80, heslo `setup_pass`),
až pět Wi-Fi sítí (`wifi_ssid` až `wifi_ssid5`) a vlastní hotspot `Morce-XXXX`, když žádná
známá síť není v dosahu nebo po držení tlačítka 5 s. Logika je v `guineapig_core`
(`setup.hpp`, hostové testy), server a Wi-Fi v `guineapig_network`. Návod:
[docs/FIRST_FLASH.md](../docs/FIRST_FLASH.md), oddíl 9. **Na desce nevyzkoušeno.**

Osobnost morčete (klíč `persona`, např. `babicka`) posílá zařízení v `hello` a přepisuje ji
věta „já jsem babička“ (`response_start.persona`, protokol 1.7.0).

Po zapnutí zesilovače se před zvukem přehraje 60 ms ticha, aby náběh zesilovače nespolkl
začátek krátkých zvuků (signál poslechu má 130 ms). Délka je odhad, na desce nezměřeno.

Po startu morče jednou kvíkne (firmware a zvuk běží) a po prvním připojení k Wi-Fi dvakrát.

Wake-up slovo: `CONFIG_GUINEAPIG_WAKE_WORD` (výchozí zapnuto) a práh
`CONFIG_GUINEAPIG_WAKE_WORD_CUTOFF_PERMILLE` (300–995, výchozí 700). Ve firmwaru je i záložní
model „Ahoj“ (práh `CONFIG_GUINEAPIG_WAKE_WORD_800_PERMILLE`, výchozí 800); přepíná se
klíčem `wake_word` v NVS (`ahoj_morce` / `ahoj`), výchozí volbu dává
`CONFIG_GUINEAPIG_WAKE_WORD_DEFAULT_AHOJ`. Model „Ahoj“ je **na desce nevyzkoušený**. V logu se objevuje
`wake-up slovo: DETEKCE`, `skoro, p=…` (nejvýš jednou za sekundu, od 0,3) a jednou po startu
nejdelší doba zpracování bloku.

Ve stejném menu je nastavení poslechu (stejné jako v simulátoru):

- *Čekání na další otázku* (`CONFIG_GUINEAPIG_FOLLOW_UP_MS`, 0–10 000 ms, výchozí 5000):
  konverzace podle `packages/protocol/DEVICE.md` oddíl 6. Po odpovědi morče bez signálu
  poslouchá další otázku; když řeč nezazní, výměnu zruší (`cancel` s `no_speech`) a krátce
  kvíkne. 0 = vypnuto.
- *Ticho, které ukončí promluvu* (`CONFIG_GUINEAPIG_SILENCE_MS`, 500–3000 ms, výchozí 1000).
- *Práh řeči* (`CONFIG_GUINEAPIG_SPEECH_THRESHOLD_PERMILLE`, 5–100, výchozí 20 = RMS 0,02
  jako v simulátoru). Podle měření na desce se zesílením mikrofonu 36 dB: řeč 84–271, ruch až 31.

Po aktivaci (tlačítko, wake-up slovo) čeká morče na řeč 5 s; když nikdo nepromluví, skončí
stejně jako konverzace (`no_speech`, krátké kvíknutí).

### CI

`.github/workflows/ci.yml` má dvě úlohy pro firmware:

- **Firmware host tests**: CMake, build, `ctest`.
- **Firmware build**: `espressif/esp-idf-ci-action` s verzí z `esp-idf-version.txt` a cílem
  `esp32s3`, `idf.py build && idf.py merge-bin`. Artefakt `guineapig-firmware-esp32s3`
  obsahuje `bootloader/bootloader.bin`, `partition_table/partition-table.bin`,
  `guineapig.bin`, `ota_data_initial.bin`, `merged-binary.bin` a `flash_args`.
- **Firmware release**: když se v `main` zvýší `PROJECT_VER` v `CMakeLists.txt` a všechny
  ostatní úlohy projdou, vydá firmware na GitHubu jako `firmware-v<verze>`.

## Aktualizace na dálku

PRD 3.6, protokol `PROTOCOL.md` 4.7. **Na desce nevyzkoušeno.**

- Kdy stahovat, přepnout, potvrdit nebo vrátit: `guineapig_core/src/update.cpp` (hostové testy
  `test_update.cpp`). Stahování a zápis do flash: `guineapig_network/src/firmware_updater.cpp`.
- Adresu skládá zařízení z `CONFIG_GUINEAPIG_FIRMWARE_URL` a verze, backend posílá jen verzi.
- Před přepnutím se do NVS zapíše `update_id` a `update_ver`. Když po startu běží jiná verze,
  nová nenaběhla a zařízení to ohlásí v `hello.failedUpdate`.
- Vydání nové verze: zvýšit `PROJECT_VER` (jen `číslo.číslo.číslo`), commit do `main`, počkat na
  CI, v administraci potvrdit.

## Internetové rádio

PRD 3.5, protokol `PROTOCOL.md` 4.8, stavy `DEVICE.md`. **Na desce nevyzkoušeno.**

- `RadioPlayer` (`guineapig_radio/src/radio_player.cpp`) běží ve vlastní úloze: otevře stream,
  dekóduje ho a po 2 s zásoby začne plnit frontu přehrávání (nejvýš asi 8 s).
- Když stream vypadne, zkouší ho po 3 s znovu: dvakrát, pokud ještě nehrál, jinak šestkrát.
  Potom automat dostane `radio_failed` a ozve se zvuk chyby.
- Stanice jsou na backendu (`apps/backend/src/radio.ts`), firmware zná jen adresu ze zprávy.
- V logu hledej řádky `radio:` (frekvence, výpadky, volná paměť na konci).

## Nahrání artefaktu z CI do desky

Podrobný postup krok za krokem pro Windows včetně režimu stahování a zálohy továrního
firmwaru: [`docs/FIRST_FLASH.md`](../docs/FIRST_FLASH.md).

Potřeba: esptool (`pip install esptool`; příkazy níže jsou pro esptool v5, ve v4 se píše
`write_flash` místo `write-flash`). Deska připojená přes USB-C.

1. V GitHub Actions otevřít běh workflow **CI** na `main`, stáhnout artefakt
   `guineapig-firmware-esp32s3` a rozbalit ho.
2. Zapsat sloučený obraz od adresy **0x0**:

   ```sh
   esptool --chip esp32s3 write-flash 0x0 merged-binary.bin
   ```

   Alternativa se samostatnými soubory (ve složce rozbaleného artefaktu):

   ```sh
   esptool --chip esp32s3 write-flash @flash_args
   ```

3. Sériový log: `idf.py -p <port> monitor`, nebo libovolný terminál na 115200 Bd.

Pokud se deska nepřihlásí jako sériový port, je potřeba ji přepnout do režimu stahování
(podle návodu M5Stack k desce). **Postup nahrání není na desce vyzkoušený.**

Sloučený obraz pokrývá i oddíl `nvs` (0x9000–0xEFFF) a vyplní ho 0xFF, takže **smaže uložené
nastavení**. Nastavení je pak potřeba zapsat znovu (další oddíl).

### Nastavení zařízení bez provisioning portálu

Portál pro Wi-Fi přijde ve fázi 4. Do té doby jde nastavení zapsat přímo do oddílu NVS.
Soubor s heslem drž **mimo repozitář**. Jmenný prostor `guineapig`, klíče `wifi_ssid`,
`wifi_pass`, `backend_url` (volitelně, přepíše Kconfig) a `device_token` (volitelně):

```csv
key,type,encoding,value
guineapig,namespace,,
wifi_ssid,data,string,<SSID>
wifi_pass,data,string,<heslo>
backend_url,data,string,wss://<backend>/ws
```

```sh
python "$IDF_PATH/components/nvs_flash/nvs_partition_generator/nvs_partition_gen.py" \
  generate nastaveni.txt nastaveni.bin 0x6000
esptool --chip esp32s3 write-flash 0x9000 nastaveni.bin
```

Ani tenhle postup zatím nikdo na desce nezkoušel.

## Co je ověřené a co ne

**Ověřené (bez desky):**

- Hostové testy jádra na PC: všechny projdou (95 testovacích případů).
- Překlad pro ESP32-S3 v `espressif/idf` ve verzi z `esp-idf-version.txt` včetně
  `idf.py merge-bin` (lokálně v Dockeru; v CI po prvním běhu workflow).

**Simulované nebo jen v testech:** síť, audio a čas v hostových testech jsou falešné
implementace rozhraní z `ports.hpp`. Testy ověřují logiku jádra, ne hardware.

**Neověřené, neladěné, vyžaduje desku (fáze 4):**

- Firmware vůbec neběžel na desce: start, PSRAM, oddíly, velikosti zásobníků, paměť.
- Audio: nastavení kodeku ES8311 (od 10. 12. 2026) je ověřené jen překladem; výchozí hlasitost
  0 dB a zesílení mikrofonu 24 dB jsou odhad. Mikrofon nikdo nezkoušel. Formát I2S (Philips, 16 bit, mono, výchozí hodiny ESP-IDF), vzorkovací frekvence
  16 kHz (XiaoZhi na této desce používá 24 kHz), zesílení, časování zesilovače (PA) a odhad
  konce přehrávání (30 ms bez dalších dat) jsou nevyzkoušené předpoklady.
- Tlačítko G41: předpoklad aktivní v nule s interním pull-upem, krátký stisk = událost
  `button`. Dlouhý stisk ani režim nastavení nejsou.
- Wi-Fi: jen připojení k síti z NVS s opakováním. Žádný provisioning portál, žádné hledání
  známých sítí.
- WebSocket: `esp_websocket_client` bez vlastního reconnectu (reconnect a backoff řídí jádro),
  TLS přes balík kořenových CA z ESP-IDF. Zavření spojení blokuje smyčku až ~1 s. Chování při
  výpadku Wi-Fi, TLS a skutečném backendu je nevyzkoušené.
- Detektor ticha je jen práh hlasitosti (RMS bloku) jako v simulátoru, žádný VAD model.
  Práh řeči, délka ticha a čekání na řeč nejsou vyzkoušené se skutečným mikrofonem; konverzace
  (poslech další otázky po odpovědi) běží jen v hostových testech. Bez AEC by morče mohlo
  slyšet dozvuk vlastní odpovědi jako řeč.
- Wake-up slovo (od 10. 12. 2026) je ověřené jen v hostových testech na syntetických
  nahrávkách a překladem; na desce ne (rychlost inference, práh, falešná spuštění).
- Není AEC. Aktualizace na dálku a rádio jsou ověřené jen hostovými testy, překladem
  a v emulátoru QEMU proti místnímu serveru bez TLS.

**Známé odchylky kodeku od TypeScriptu:** escape `\u0000` v řetězci, osamocené surrogate
escapy (`\ud800`) a zanoření JSON hlubší než 1000 úrovní C++ odmítne, `JSON.parse` je přijme.
Žádná fixture je neobsahuje a žádná platná zpráva protokolu je nepotřebuje.
