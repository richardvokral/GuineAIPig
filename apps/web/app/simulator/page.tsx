import type { Metadata } from 'next';
import { Simulator } from './Simulator';

export const metadata: Metadata = { title: 'Virtuální morče' };

export default function SimulatorPage() {
  return <Simulator />;
}
