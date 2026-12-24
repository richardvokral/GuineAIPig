'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isPublicPath } from '@/lib/access';

/**
 * Na veřejné stránce hlavička není: odkazy vedou za heslo a už jejich přednačtení by
 * v prohlížeči vyvolalo přihlašovací okno.
 */
export function SiteHeader() {
  if (isPublicPath(usePathname())) return null;
  return (
    <header className="site-header">
      <Link href="/" className="brand">
        🐹 AI morče
      </Link>
      <nav>
        <Link href="/simulator">Simulátor</Link>
        <Link href="/admin">Administrace</Link>
        <Link href="/veverka">Návod</Link>
      </nav>
    </header>
  );
}
