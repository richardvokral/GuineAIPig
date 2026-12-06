# GuineAIPig — AI morče 🐹

Interaktivní plyšové morče s českou hlasovou konverzací. Požadavky jsou v [PRD.md](PRD.md),
aktuální stav v [docs/STATUS.md](docs/STATUS.md), rozhodnutí v [docs/DECISIONS.md](docs/DECISIONS.md), nasazení v
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Struktura

| Cesta | Obsah |
| --- | --- |
| `packages/protocol/` | Protokol v1 ([PROTOCOL.md](packages/protocol/PROTOCOL.md)), typy, validace, fixtures, JSON Schema |
| `packages/client/` | Klient protokolu (reconnect, ping, stav výměny) pro prohlížeč i Node.js |
| `apps/backend/` | Node.js backend: HTTP + WebSocket, STT → LLM → TTS (výchozí **mock** režim bez AI) |
| `apps/web/` | Next.js: virtuální morče `/simulator`, administrace `/admin`, tokeny `/api/token` |
| `tests/` | Integrační test celé cesty a syntetické WAV fixtures |

## Vývoj

Potřebuješ Node.js 22 (viz `.nvmrc`).

```bash
npm ci
npm run check        # build balíčků, lint, formát, typy, testy, build
npm run dev:backend  # backend na ws://localhost:8787/ws v mock režimu
npm run dev:web      # web na http://localhost:3000/simulator
npm run test:e2e     # e2e test simulátoru v Chromiu (po npm run build)
```

Testy a CI běží bez API klíčů, bez mikrofonu a bez ESP32.
