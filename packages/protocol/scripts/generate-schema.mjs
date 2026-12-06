// Vygeneruje JSON Schema protokolu (pro firmware a jiné klienty). Spouštět po `npm run build`.
import { writeFileSync } from 'node:fs';
import { buildJsonSchema } from '../dist/index.js';

const target = new URL('../schema/protocol-v1.schema.json', import.meta.url);
writeFileSync(target, `${JSON.stringify(buildJsonSchema(), null, 2)}\n`);
console.log(`Written ${target.pathname}`);
