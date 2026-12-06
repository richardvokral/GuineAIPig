#!/usr/bin/env node
/** Zkopíruje lokální zvuky z assets/sounds do public/sounds (simulátor je načte jako „flash“). */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';

const from = new URL('../../../assets/sounds/', import.meta.url);
const to = new URL('../public/sounds/', import.meta.url);
mkdirSync(to, { recursive: true });
const files = readdirSync(from).filter((f) => f.endsWith('.wav') || f === 'manifest.json');
for (const file of files) copyFileSync(new URL(file, from), new URL(file, to));
console.warn(`copy-sounds: ${files.length} souborů do apps/web/public/sounds/`);
