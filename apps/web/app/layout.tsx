import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'AI morče',
  description: 'Virtuální morče s českou hlasovou konverzací',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="cs">
      <body>
        <header className="site-header">
          <Link href="/" className="brand">
            🐹 AI morče
          </Link>
          <nav>
            <Link href="/simulator">Simulátor</Link>
            <Link href="/admin">Administrace</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
