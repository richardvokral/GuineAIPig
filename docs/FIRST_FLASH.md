# První nahrání firmwaru do desky (Windows)

Návod pro **M5Stack Atom VoiceS3R (SKU C126-ECHO)** a notebook s Windows. Vede od rozbalené
desky k prvnímu sériovému logu.

> **Vyzkoušeno jednou (Richard, 10. 12. 2026, Windows, esptool 5.7.0):** port, záloha,
> nahrání, log a tlačítko podle tohoto návodu fungovaly. Údaje o desce jsou z oficiální stránky
> <https://docs.m5stack.com/en/core/Atom_VoiceS3R> (čteno 10. 12. 2026).

## Co první test ukáže a co ne

Firmware z CI na desce nastartuje, píše log a na tlačítko přehraje lokální zvuk (bez sítě
signál offline). Morče se nepřipojí k Wi-Fi ani k backendu (není nastavení). Mikrofon a
ovladač kodeku ES8311 chybí; při prvním testu reproduktor přesto hrál, nejspíš proto, že
kodek zůstal nastavený z továrního firmwaru (deska nebyla mezitím bez napájení). Jestli hraje
i po odpojení od USB, není ověřené.

## 1. Co stáhnout

1. **Firmware:** na GitHubu otevřít **Actions** → poslední zelený běh workflow **CI** na
   `main` → dole **Artifacts** → `guineapig-firmware-esp32s3`. Je potřeba být přihlášený.
   ZIP rozbalit, například do `C:\morce\fw`. Artefakty se po 30 dnech mažou; nový vznikne
   s každým commitem do `main`. Vydané verze jsou bez přihlášení a bez mazání v **Releases**
   (`firmware-v…`), tam jsou stejné soubory jednotlivě.
2. **esptool** (Python 3 už je nainstalovaný kvůli `wakeword/listen.py`):

   ```powershell
   pip install esptool
   ```

   Příkazy níže jsou pro esptool v5. Ve v4 se píše `read_flash` a `write_flash`.
   Samotný příkaz `esptool` Windows nemusí najít, proto se níže spouští přes
   `python -m esptool`.

3. **Volitelně tovární firmware od M5Stack** (Windows, obnoví původní stav desky bez zálohy):
   <https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1182/Atom_EchoS3R_Easy_Loader_for_win.exe>
   („Atom VoiceS3R Factory UAC Firmware Easyloader“, odkaz ze stránky desky).

## 2. Připojení a režim stahování

1. Připojit Atom k notebooku **datovým** kabelem USB-C. Nabíjecí kabel bez datových vodičů
   je nejčastější důvod, proč se deska neobjeví.
2. Přepnout desku do režimu stahování. Stránka M5Stack doslova:

   > Press and hold the reset button until the internal green LED lights up, then release it.
   > The green LED turns off, indicating that the device has entered download mode.

   Tedy: podržet tlačítko **reset** (malé tlačítko na boku, ne velké horní), dokud se uvnitř
   nerozsvítí zelená LED, a pustit. Jak dlouho držet stránka neuvádí (u příbuzných Atomů S3
   asi 2 s).

## 3. Zjištění portu

Deska se ve Windows ohlásí jako sériový port (COMx), i když je připojená přes USB.

```powershell
python -m serial.tools.list_ports -v
```

Hledaný port je ten, který přibude po připojení Atomu (spustit jednou bez desky a jednou
s ní). U čipů Espressif s vestavěným USB bývá ve výpisu `VID:PID=303A:1001`.

Ověřeno: USB-C je zapojené na vestavěné USB čipu (esptool hlásí „USB mode: USB-Serial/JTAG“),
Windows ovladač nepotřebují. Když Windows desku nevidí vůbec, pomůže tenhle výpis všech
USB zařízení; Atom je řádek s `VID_303A` (třída `Ports`, „USB Serial Device (COMx)“):

```powershell
Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match '^USB' } | Sort-Object InstanceId | Format-Table Status, Class, FriendlyName, InstanceId -AutoSize
```

Když v něm řádek s `VID_303A` chybí, k notebooku nejdou data: jiný kabel, jiný port, přímo
do notebooku (ne přes monitor nebo dock), případně režim stahování z kroku 2.

Ve Správci zařízení (Device Manager) je port pod **Ports (COM & LPT)**; sekce se zobrazí, až
když je nějaký port připojený.

## 4. Záloha továrního firmwaru

Před prvním přepsáním. Trvá několik minut, soubor má 8 MB.

```powershell
python -m esptool --chip esp32s3 --port COM5 read-flash 0 0x800000 C:\morce\tovarni-zaloha.bin
```

`COM5` nahradit skutečným portem. Zálohu neukládat do repozitáře. Návrat k továrnímu stavu:

```powershell
python -m esptool --chip esp32s3 --port COM5 write-flash 0x0 C:\morce\tovarni-zaloha.bin
```

## 5. Nahrání firmwaru

Ve složce s rozbaleným artefaktem:

```powershell
cd C:\morce\fw
python -m esptool --chip esp32s3 --port COM5 write-flash 0x0 merged-binary.bin
```

Když se esptool nepřipojí (`Failed to connect`), deska není v režimu stahování: zopakovat
krok 2 a příkaz spustit znovu. Číslo portu se po přepnutí režimu může změnit, případně ho
znovu zjistit podle kroku 3.

## 6. Sériový log

Po nahrání desku restartovat (krátký stisk reset, nebo odpojit a připojit USB) a **potom**
otevřít log:

```powershell
python -m serial.tools.miniterm COM5 115200 --dtr 0 --rts 0
```

Ukončení `Ctrl+]`. Potom několikrát stisknout velké horní tlačítko (G41); každý stisk přidá
řádky `device: idle/offline -> reacting/offline (button)` a `… (playback_done)` a zazní zvuk.

Reset při otevřeném logu na okamžik odpojí USB port a miniterm spadne
(`ClearCommError failed`); stačí ho spustit znovu. Log od úplného startu se takhle zachytit
nedá (přepnutí RTS v minitermu desku nerestartuje) – chce to `idf.py monitor` nebo úpravu
firmwaru.

**Očekávaný výsledek:**

- řádek `morče … (verze 0.1.0)`,
- varování, že Wi-Fi a adresa backendu nejsou nastavené,
- varování o chybějící inicializaci kodeku ES8311.

**Chyba:** restart stále dokola (`rst:`, `Guru Meditation`), hláška o PSRAM, nebo žádný
výstup. Žádný výstup může znamenat i to, že log jde jen na UART a ne na USB; i to je
užitečná informace.

## 7. Co poslat zpět

Celý log od startu včetně stisků tlačítka (bez hesel, žádná v něm být nemají) a poznámku,
co z kroků 2–6 fungovalo jinak, než je tu napsané. Podle toho se doplní ovladač ES8311,
potom Wi-Fi a přihlášení zařízení k backendu (fáze 4) a tento návod se opraví.

## 8. Wi-Fi a adresa backendu

Portál pro nastavení Wi-Fi zatím není, údaje se zapisují přes USB do oddílu NVS. **Soubor
s heslem nikdy neukládat do repozitáře.** Vyzkoušeno jen vytvoření souboru na PC, zápis do
desky a připojení k Wi-Fi zatím ne.

1. Nainstalovat generátor oddílu NVS (jednou):

   ```powershell
   python -m pip install esp-idf-nvs-partition-gen
   ```

2. Na webu morčete otevřít **/admin** → **Nastavení zařízení** → **Vydat token pro zařízení**.
   Stránka ukáže hotový obsah souboru s adresou backendu a tokenem (platí 366 dní). Zkopírovat
   ho do Poznámkového bloku, přepsat `NAZEV_SITE` a `HESLO` a uložit jako
   `C:\morce\nastaveni.txt` (UTF-8). Hodnoty bez uvozovek; čárka v názvu sítě nebo v hesle
   formát rozbije. Vyplněný soubor vypadá takhle (smyšlené hodnoty):

   ```csv
   key,type,encoding,value
   guineapig,namespace,,
   wifi_ssid,data,string,Domaci-WiFi
   wifi_pass,data,string,TajneHeslo123
   backend_url,data,string,wss://morce-backend.example.app/ws
   device_token,data,string,gp1.eyJraW5kIjoiZGV2aWNlIn0.PrikladPodpisu
   setup_pass,data,string,MojeHesloNastaveni
   ```

   Soubor je obyčejný text; přípona `.txt` generátoru nevadí (ověřeno) a v Poznámkovém
   bloku se otevírá sama. Řádek `setup_pass` (8 až 63 znaků) je heslo stránky nastavení
   a vlastního hotspotu morčete, viz oddíl 9. Další sítě: `wifi_ssid2` a `wifi_pass2`
   až `wifi_ssid5` a `wifi_pass5`.

   Síť musí být 2,4 GHz (ESP32-S3 neumí 5 GHz). Token je tajný stejně jako heslo.

3. Vytvořit obraz a zapsat ho na adresu oddílu `nvs` (0x9000, velikost 0x6000):

   ```powershell
   cd C:\morce
   python -m esp_idf_nvs_partition_gen generate nastaveni.txt nastaveni.bin 0x6000
   python -m esptool --chip esp32s3 --port COM5 write-flash 0x9000 nastaveni.bin
   ```

4. Otevřít log (krok 6) a sledovat řádky Wi-Fi a spojení s backendem.

### Ladicí hodnoty ve stejném souboru

Do `nastaveni.txt` jde přidat i ladicí hodnoty, aby se kvůli nim nemusel překládat firmware.
Všechny jsou nepovinné; chybějící řádek znamená výchozí hodnotu. Hodnota mimo rozsah se
ignoruje a v logu je varování. Po změně souboru zopakovat krok 3 (zápis přepíše celé nastavení,
proto v souboru musí zůstat i Wi-Fi a token).

| Klíč | Rozsah | Výchozí | Význam |
| --- | --- | --- | --- |
| `volume` | 0–10 | 8 | Hlasitost reproduktoru. 0 = ticho, krok 3 dB, 9 a 10 mohou zkreslovat. |
| `mic_gain_db` | 0–42 | 36 | Zesílení mikrofonu v dB (kroky po 6). |
| `speech_thr` | 5–100 | 20 | Práh řeči v tisícinách plného rozsahu. |
| `wake_word` | `ahoj_morce`, `ahoj` | `ahoj_morce` | Které wake-up slovo morče poslouchá. `ahoj` je záloha: reaguje na samotné „Ahoj“ (i „Ahoj mami“), takže se spouští častěji omylem. |
| `wake_cutoff` | 300–995 | 700 („Ahoj morče“), 800 („Ahoj“) | Práh právě vybraného wake-up slova v tisícinách. Nižší = citlivější, víc falešných spuštění. |
| `persona` | text | (výchozí) | Osobnost morčete, např. `babicka`. Platné názvy zná backend. |
| `silence_ms` | 500–3000 | 1000 | Ticho, které ukončí promluvu. |
| `follow_up_ms` | 0–10000 | 5000 | Čekání na další otázku, 0 = vypnuto. |

Příklad řádků navíc (citlivější wake-up slovo, tišší reproduktor):

```csv
volume,data,string,6
wake_cutoff,data,string,500
```

Přepnutí na záložní wake-up slovo „Ahoj“ (oba modely jsou ve firmwaru, nový firmware není
potřeba; zpět řádek smazat nebo napsat `ahoj_morce`):

```csv
wake_word,data,string,ahoj
```

Po startu je v logu řádek `wake-up slovo: ahoj, model … B, … prah … promile`.

Hlasitost jde změnit i hlasem: „Ahoj morče“ a po signálu „hlasitost 6“. Morče ji nastaví,
uloží do stejného klíče `volume` a kvíkne novou hlasitostí. Pozdější zápis souboru hlasem
nastavenou hodnotu přepíše (nebo vrátí na výchozí, když v souboru řádek `volume` není).

Stejně funguje osobnost. Pro dárek ji jde přednastavit řádkem v souboru:

```csv
persona,data,string,babicka
```

Nebo hlasem: „Ahoj morče“ a po signálu „já jsem babička“. Morče odpoví už jako morče pro
babičku a osobnost si uloží do klíče `persona`. Zpět na výchozí: „já jsem dítě“ (nebo kluk,
holka). Osobnosti a jejich texty jsou v `apps/backend/src/providers/persona.ts`.
**Osobnost nastavená v administraci webu (`/admin` → Hračky) má před touto hodnotou přednost**;
volba hlasem se zapíše i tam.

## 9. Nastavení z mobilu a více Wi-Fi sítí

**Na desce nevyzkoušeno** (ověřeno testy na PC a překladem). Funguje jen s řádkem
`setup_pass` v nastavení; bez něj stránka ani hotspot neběží.

**Stránka nastavení.** Když je morče připojené k Wi-Fi, otevři v mobilu ve stejné síti
`http://morce.local`, nebo IP adresu z logu (řádek `wifi: připojeno, nastavení na
http://…`). Na starších Androidech `morce.local` nefunguje, pak jen IP adresa. Prohlížeč se
zeptá na jméno a heslo: jméno je libovolné, heslo je `setup_pass`. Na stránce jde změnit
až pět Wi-Fi sítí, hlasitost, wake-up slovo a jeho práh, ostatní ladicí hodnoty, osobnost,
adresu backendu, token a heslo nastavení. Hesla a token stránka neukazuje; prázdné pole
znamená beze změny. Po uložení se morče samo restartuje.

**Více sítí.** Morče po zapnutí hledá sítě a připojí se k té uložené, která je v dosahu
a má nejsilnější signál. Když se třikrát nepřipojí, zkusí jinou uloženou síť.

**Vlastní hotspot.** Když žádná uložená síť není v dosahu (asi po 20 s) nebo žádná uložená
není, morče zapne Wi-Fi `Morce-XXXX` (heslo `setup_pass`). Připoj se k ní mobilem a otevři
`http://192.168.4.1`. Dál přitom hledá známé sítě; když se připojí a k hotspotu nikdo
připojený není, hotspot vypne. Hotspot jde zapnout i ručně: držet tlačítko 5 s (zůstane do
restartu, v klidu zazní signál nastavení).

**Bezpečnost.** Stránka je obyčejné HTTP v místní síti: heslo i odeslaný formulář může
odposlechnout, kdo je ve stejné Wi-Fi. Hotspot je šifrovaný (WPA2). Zápis souboru přes USB
(krok 3 oddílu 8) přepíše všechno, co bylo nastaveno ze stránky.

### Zvukové signály pro hledání závad

| Co je slyšet | Co to znamená |
| --- | --- |
| Jedno kvíknutí po zapnutí | Firmware běží, kodek a reproduktor fungují. |
| Dvě kvíknutí krátce potom | Wi-Fi je připojená (jen poprvé po zapnutí a jen v klidu). |
| Jen jedno kvíknutí | Wi-Fi se nepřipojila: špatný název nebo heslo, síť 5 GHz, slabý signál. |
| Ticho | Firmware neběží, nebo je `volume` 0. |

Spojení s backendem signál nemá; pozná se podle řádků v logu a v administraci.

**Pozor na pořadí:** `merged-binary.bin` od adresy 0x0 nastavení smaže. Novou verzi firmwaru
proto nahrávat buď před nastavením, nebo jen aplikaci, která nastavení zachová:

```powershell
python -m esptool --chip esp32s3 --port COM5 write-flash 0x610000 ota_data_initial.bin 0x10000 guineapig.bin
```

Soubor `ota_data_initial.bin` říká desce, že má spustit firmware z adresy 0x10000. Bez něj by po
aktualizaci na dálku mohla dál běžet verze z druhého místa v paměti.

## 10. Přechod na aktualizace na dálku (jednou, přes USB)

Přechod na 0.2.0 i aktualizace na 0.3.0 na dálku na desce prošly (Richard, 23. 12. 2026). Návrat
k předchozí verzi je ověřený jen v emulátoru.

Verze 0.2.0 a novější mají v paměti dvě místa pro firmware. Kdo má v desce verzi 0.1.0, musí
jednou nahrát i nový zavaděč a rozdělení paměti. **Uložené nastavení (Wi-Fi, token, hesla)
zůstane.** Z vydání `firmware-v0.2.0` v **Releases** stáhnout čtyři soubory do jedné složky,
desku přepnout do režimu stahování (krok 2) a:

```powershell
python -m esptool --chip esp32s3 --port COM5 write-flash 0x0 bootloader.bin 0x8000 partition-table.bin 0x610000 ota_data_initial.bin 0x10000 guineapig.bin
```

`merged-binary.bin` tady nepoužívat, nastavení by smazal. Po restartu má hračka jednou kvíknout,
po připojení k Wi-Fi dvakrát, a v administraci webu se v části **Firmware** ukáže s verzí 0.2.0.

Další verze už jdou na dálku: v administraci u vydané verze kliknout na **Potvrdit**. Hračka se
o ní dozví při příštím připojení (oslovení, tlačítko, nejpozději za den), po 20 s klidu ji stáhne
a potichu se restartuje. Když se nová verze do 10 minut nespojí s backendem nebo se mezitím
vypne proud, vrátí se předchozí a administrace to ukáže; další pokus je nové potvrzení.

## 11. Další hračka

1. Kroky 1 až 5 s poslední vydanou verzí: nová deska nemá co ztratit, proto `merged-binary.bin`
   od adresy 0x0.
2. Oddíl 8: `nastaveni.txt` pro tenhle kus. V `/admin` vydat **vlastní token** a zvolit jiné
   heslo `setup_pass`.
3. Po prvním připojení se hračka sama objeví v `/admin` → **Hračky** jako „Hračka bez názvu“.
   Pozná se podle posledních čtyř znaků ID, stejné má v názvu hotspotu. Pojmenovat a nastavit.

Potvrzená verze firmwaru platí pro všechny hračky.

## Údaje o desce z dokumentace M5Stack

| Co | Hodnota |
| --- | --- |
| Modul | ESP32-S3-PICO-1-N8R8, 8 MB flash, 8 MB Octal PSRAM |
| Kodek ES8311 | I2C SDA G45, SCL G0; I2S MCLK G11, BCLK G17, WS G3, DOUT G48, DIN G4 |
| Zesilovač NS4150B | řízení G18 |
| Tlačítko (uživatelské) | G41 |
| IR vysílač | G47 |
| Konektor HY2.0-4P | žlutý G2, bílý G1, 5 V, GND |
| Napájení | 5 V přes USB-C |

Schémata: `Sch_M5_AtomS3R_v0.4.1.pdf` a `Sch_M5_AtomEchoS3R_Audio_v1.0_20250716.pdf`
(odkazy na stránce desky). Zelenou LED podle schématu neřídí ESP32, ale pomocný čip PMS150G,
který obsluhuje tlačítko reset a režim nahrávání; firmware ji rozsvítit nemůže. Řadič RGB LED
(LP5562) je ve schématu označený jako neosazený.
