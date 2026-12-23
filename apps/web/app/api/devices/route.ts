import type { NextRequest } from 'next/server';
import { forwardToBackend } from '@/lib/backend-admin';

export const dynamic = 'force-dynamic';

/** Uložení nastavení hračky (`DeviceSettingsUpdate`). */
export function POST(request: NextRequest) {
  return forwardToBackend(request, '/devices');
}
