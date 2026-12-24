import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SiteHeader } from '@/components/SiteHeader';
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
        <SiteHeader />
        <main>{children}</main>
      </body>
    </html>
  );
}
