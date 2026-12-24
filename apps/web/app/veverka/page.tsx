import type { Metadata } from 'next';

/**
 * Veřejný návod bez hesla (lib/access.ts). Nepatří sem hesla, adresy backendu, osobní údaje
 * ani odkazy na stránky za heslem.
 */
export const metadata: Metadata = {
  title: 'Jak na veverku',
  description: 'Jak si s veverkou povídat, pustit rádio a připojit ji k Wi-Fi',
};

const PHRASES = [
  ['Povídání', '„Ahoj!“ … píp … „Co máš nejradši k jídlu?“'],
  ['Představení', '„Já jsem Jana.“ Když tě zná, začne si s tebou povídat po tvém.'],
  ['Zpátky na začátek', '„Změň osobnost.“'],
  ['Rádio', '„Pusť rádio Beat.“ „Pusť Radiožurnál.“ „Jaká rádia umíš?“'],
  ['Hlasitost', '„Hlasitost osm.“ Od 0 (ticho) do 10 (nejvíc).'],
  ['Zvuky', '„Zapískej!“ „Zavrň!“'],
] as const;

export default function SquirrelGuide() {
  return (
    <div className="guide">
      <header className="guide-hero">
        <div className="guide-squirrel" aria-hidden="true">
          🐿️
        </div>
        <h1>Jak na veverku</h1>
        <p>Povídá si česky, pouští rádio a má ráda oříšky.</p>
        <nav aria-label="Obsah">
          <a href="#mluveni">Jak s ní mluvit</a>
          <a href="#tlacitko">Tlačítko</a>
          <a href="#wifi">Nová Wi-Fi</a>
          <a href="#potize">Když něco nejde</a>
        </nav>
      </header>

      <section className="card prose" id="mluveni">
        <h2>Jak s ní mluvit</h2>
        <ol>
          <li>
            Zapoj ji do USB nabíječky nebo powerbanky. Jednou pískne, a když se připojí k Wi-Fi,
            pískne ještě dvakrát.
          </li>
          <li>
            Řekni <strong>„Ahoj“</strong>, nebo krátce stiskni tlačítko.
          </li>
          <li>
            Počkej na <strong>pípnutí</strong> a pak mluv. Když asi vteřinu mlčíš, začne odpovídat.
          </li>
          <li>
            Po odpovědi můžeš hned pokračovat, budit ji znovu nemusíš. Když pět vteřin nic neřekneš,
            pískne a přestane poslouchat.
          </li>
        </ol>
        <p>
          Dokud mluví ona, neslyší tě. Nech ji domluvit, nebo ji zastav tlačítkem. Najednou
          poslouchá nejvýš 15 vteřin.
        </p>

        <h3>Co jí můžeš říct</h3>
        <dl className="guide-phrases">
          {PHRASES.map(([label, text]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <p className="muted">
          Na probuzení čeká sama, bez internetu. Teprve po probuzení se to, co řekneš, posílá přes
          internet, aby rozuměla a mohla odpovědět.
        </p>
      </section>

      <section className="card prose" id="tlacitko">
        <h2>Tlačítko</h2>
        <ul>
          <li>
            <strong>Krátce, když je v klidu:</strong> začne poslouchat.
          </li>
          <li>
            <strong>Krátce, když mluví nebo hraje rádio:</strong> přestane. Rádio jde vypnout jen
            takhle.
          </li>
          <li>
            <strong>Držet 5 vteřin:</strong> zapne vlastní Wi-Fi pro nastavení.
          </li>
        </ul>
      </section>

      <section className="card prose" id="wifi">
        <h2>Připojení k nové Wi-Fi</h2>
        <p>
          Připrav si mobil, název a heslo nové Wi-Fi a <strong>heslo k nastavení veverky</strong>.
          To máš od toho, kdo ti ji dal. Wi-Fi musí být 2,4 GHz, síť jen s 5 GHz veverka nevidí.
        </p>
        <ol>
          <li>
            Zapni veverku. Když do půl minuty nenajde známou síť, zapne si vlastní Wi-Fi sama. Jinak
            <strong> drž tlačítko 5 vteřin</strong>. Pípání během držení nevadí.
          </li>
          <li>
            Připoj mobil k Wi-Fi <strong>Morce-XXXX</strong> (místo XXXX má každá veverka jiné
            znaky). Heslo je heslo k nastavení. Upozornění, že síť nemá internet, potvrď a zůstaň
            připojený.
          </li>
          <li>
            V prohlížeči otevři <a href="http://192.168.4.1">http://192.168.4.1</a>. Jméno napiš
            jakékoli, heslo je zase to k nastavení.
          </li>
          <li>
            V části „Wi-Fi sítě“ vyplň název a heslo do <strong>prázdného políčka</strong>. Původní
            sítě nech být, pamatuje si jich až pět. Ostatní nastavení neměň.
          </li>
          <li>
            Dole klepni na „Uložit a restartovat morče“. Až se připojí,{' '}
            <strong>dvakrát pískne</strong>
            {'. '}Mobil pak vrať na svou Wi-Fi.
          </li>
        </ol>
        <p className="muted">
          Tuhle stránku si nech otevřenou nebo vyfoť: na Wi-Fi veverky internet nejde.
        </p>
      </section>

      <section className="card prose" id="potize">
        <h2>Když něco nejde</h2>
        <details>
          <summary>Nereaguje na „Ahoj“</summary>
          <p>
            Řekni to zblízka, zřetelně a chvíli počkej na pípnutí. Když hraje rádio nebo mluví,
            neposlouchá. Vždycky jde použít tlačítko.
          </p>
        </details>
        <details>
          <summary>Ozve se, i když na ni nikdo nemluví</summary>
          <p>
            Slyšela „ahoj“, které patřilo někomu jinému, nebo podobné slovo. Zastav ji tlačítkem,
            nebo pět vteřin mlč a přestane poslouchat sama.
          </p>
        </details>
        <details>
          <summary>Po zapnutí pískne jen jednou</summary>
          <p>
            Nepřipojila se k Wi-Fi. Zkontroluj, že síť funguje, nebo ji{' '}
            <a href="#wifi">nastav znovu</a>.
          </p>
        </details>
        <details>
          <summary>Neozve se vůbec</summary>
          <p>
            Vytáhni napájení a po chvíli ho zapoj. Zkus i jiný kabel nebo nabíječku, některé
            powerbanky se při malém odběru samy vypínají. Když se připojí, ale mlčí, může mít
            hlasitost 0: stiskni tlačítko a řekni „Hlasitost osm“.
          </p>
        </details>
        <details>
          <summary>Nevidím Wi-Fi Morce-XXXX</summary>
          <p>
            Buď blízko, chvíli počkej a obnov seznam sítí v mobilu. Pak zkus znovu držet tlačítko
            celých 5 vteřin.
          </p>
        </details>
        <details>
          <summary>Stránka 192.168.4.1 se neotevře</summary>
          <p>
            Ověř, že je mobil pořád na Wi-Fi veverky, a na chvíli vypni mobilní data. Adresu napiš
            celou i s http://.
          </p>
        </details>
        <details>
          <summary>Mluví, ale odpovídá mimo nebo hlásí chybu</summary>
          <p>
            Mluv až po pípnutí, z menší vzdálenosti a bez hluku kolem. Když to nepomůže, odpoj ji a
            znovu zapoj.
          </p>
        </details>
        <p>Pořád nic? Ozvi se tomu, od koho veverku máš.</p>
      </section>
    </div>
  );
}
