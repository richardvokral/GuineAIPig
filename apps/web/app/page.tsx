import Link from 'next/link';

export default function Home() {
  return (
    <section className="card prose">
      <h1>AI morče</h1>
      <p>
        Interaktivní plyšové morče s českou hlasovou konverzací. Dokud není hotový hardware, mluví
        se s ním tady v prohlížeči.
      </p>
      <ul>
        <li>
          <Link href="/simulator">Virtuální morče</Link>: mikrofon, push-to-talk, log a latence.
        </li>
        <li>
          <Link href="/admin">Administrace</Link>: stav backendu.
        </li>
      </ul>
      <p className="muted">
        Simulátor používá stejný protokol jako budoucí zařízení, ale není emulátorem ESP32.
      </p>
    </section>
  );
}
