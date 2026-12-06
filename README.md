# GuineAIPig — AI morče 🐹

Interaktivní plyšové morče s českou hlasovou konverzací. Požadavky jsou v [PRD.md](PRD.md),
aktuální stav v [docs/STATUS.md](docs/STATUS.md), rozhodnutí v [docs/DECISIONS.md](docs/DECISIONS.md).

## Struktura

| Cesta | Obsah |
| --- | --- |
| `packages/protocol/` | Protokol v1 ([PROTOCOL.md](packages/protocol/PROTOCOL.md)), typy, validace, fixtures, JSON Schema |
| `apps/backend/` | Node.js backend: HTTP + WebSocket, STT → LLM → TTS (výchozí **mock** režim bez AI) |

## Vývoj

Potřebuješ Node.js 22 (viz `.nvmrc`).

```bash
npm ci
npm run check        # build balíčků, lint, formát, typy, testy, build
npm run dev:backend  # backend na ws://localhost:8787/ws v mock režimu
```

Testy a CI běží bez API klíčů, bez mikrofonu a bez ESP32.
