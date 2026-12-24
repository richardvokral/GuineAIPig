import { expect, test, type Page } from '@playwright/test';

/** Reakce bez sítě: jeden z OFFLINE_REACTION_SOUNDS. */
const OFFLINE_REACTION = /Lokální zvuk „(squeak|squeak_long|purr)“ \(bez sítě\)/;

const SETTINGS_KEY = 'guineaipig-simulator-settings';

// Falešný mikrofon Chromia pípá, takže by konverzace (další otázka) běžela donekonečna.
// Testy ji mají vypnutou, pokud si ji samy nezapnou; uložené nastavení se nepřepisuje.
test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ followUpMs: 0 }));
  }, SETTINGS_KEY);
});

async function powerOn(page: Page) {
  await page.goto('/simulator');
  await page.getByTestId('connect').click();
}

async function connect(page: Page) {
  await powerOn(page);
  await expect(page.getByTestId('connection')).toHaveText('connected');
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
  await expect(page.getByText('MOCK režim')).toBeVisible();
}

test('test tone runs a full mock exchange', async ({ page }) => {
  await connect(page);
  await page.getByTestId('test-tone').click();
  const exchange = page.locator('.exchange').first();
  await expect(exchange).toHaveClass(/result-completed/);
  await expect(exchange).toContainText('Ty:');
  await expect(exchange).toContainText('zkušební odpověď');
  await expect(exchange).toContainText(/celkem \d+ ms/);
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('push-to-talk with the fake microphone, then stop the answer', async ({ page }) => {
  await connect(page);
  await page.getByTestId('ptt').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Poslouchá');
  await expect(page.getByText('Mikrofon je aktivní')).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByTestId('ptt').click();
  await expect(page.getByText('Mikrofon je aktivní')).toBeHidden();
  await expect(page.getByTestId('pig-state')).toHaveText('Mluví');
  await page.getByTestId('stop').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
  await expect(page.locator('.exchange').first()).toHaveClass(/result-(cancelled|completed)/);
});

test('simulated wake word starts a marked exchange, the device button ends it', async ({
  page,
}) => {
  await connect(page);
  await page.getByTestId('wake-word').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Poslouchá');
  await expect(page.getByText('Mikrofon je aktivní')).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByTestId('device-button').click();
  const exchange = page.locator('.exchange').first();
  await expect(exchange).toContainText('wake-up slovo');
  await expect(exchange).toContainText('SIMULACE');
  await expect(exchange).toHaveClass(/result-completed/);
  await expect(page.getByTestId('log')).toContainText('"simulated":true');
});

test('after the answer the guinea pig listens for a follow-up question', async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ followUpMs: 10_000 }));
  }, SETTINGS_KEY);
  await connect(page);
  await page.getByTestId('wake-word').click();
  await expect(page.getByText('Mikrofon je aktivní')).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByTestId('device-button').click();
  const followUp = page.locator('.exchange').first();
  await expect(followUp).toContainText('další otázka', { timeout: 10_000 });
  await expect(page.getByTestId('pig-state')).toHaveText('Poslouchá');
  await expect(page.locator('.exchange').nth(1)).toHaveClass(/result-completed/);
  await page.getByTestId('stop').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('the "pískej" command answers with a local sound', async ({ page }) => {
  await connect(page);
  await page.getByTestId('squeak-command').click();
  const exchange = page.locator('.exchange').first();
  await expect(exchange).toHaveClass(/result-completed/);
  await expect(exchange).toContainText('Pískej!');
  await expect(exchange).toContainText('lokální zvuk „squeak“');
  await expect(page.getByTestId('log')).toContainText('"type":"play_local_sound"');
  await expect(page.getByTestId('log')).toContainText('Lokální zvuk „squeak“');
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('the radio command streams a station until the device button', async ({ page }) => {
  // Místo skutečného rádia krátký lokální zvuk; živý internet test nepotřebuje.
  let requests = 0;
  await page.route('https://icecast2.play.cz/**', async (route) => {
    requests++;
    const sound = await page.request.get('/sounds/purr.wav');
    await route.fulfill({ contentType: 'audio/wav', body: await sound.body() });
  });
  await powerOn(page);
  await page.getByTestId('radio-command').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Hraje rádio Beat', { timeout: 10_000 });
  await expect.poll(() => requests).toBeGreaterThan(0);
  await expect(page.getByTestId('device-state')).toHaveText('radio, online');

  await page.getByTestId('device-button').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('a dead radio stream ends with the error sound', async ({ page }) => {
  await page.route('https://icecast2.play.cz/**', (route) => route.abort());
  await powerOn(page);
  await page.getByTestId('radio-command').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Hraje rádio Beat', { timeout: 10_000 });
  await expect(page.getByTestId('pig-state')).toHaveText('Chyba', { timeout: 10_000 });
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká', { timeout: 10_000 });
});

test('without network the wake word plays a local sound', async ({ page }) => {
  await connect(page);
  await page.getByTestId('network-toggle').click();
  await expect(page.getByTestId('connection')).toHaveText('disconnected');
  await expect(page.getByTestId('pig-state')).toHaveText('Offline');
  await expect(page.getByTestId('log')).toContainText('Lokální zvuk „offline“ (bez sítě)');
  // Mimo „idle“ (během signálu offline) se wake-up slovo ignoruje (DEVICE.md 6).
  await expect(page.getByTestId('device-state')).toHaveText('idle, offline');

  await page.getByTestId('wake-word').click();
  await expect(page.getByTestId('log')).toContainText(OFFLINE_REACTION);
  await expect(page.getByTestId('pig-state')).toHaveText('Offline');
  await expect(page.getByTestId('device-state')).toHaveText('idle, offline');

  await page.getByTestId('network-toggle').click();
  await expect(page.getByTestId('connection')).toHaveText('connected');
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('a backend outage does not block the guinea pig', async ({ page }) => {
  // SIMULACE výpadku serveru: každé WebSocket spojení hned spadne, klient se pořád připojuje.
  await page.routeWebSocket(/\/ws$/, (ws) => ws.close({ code: 1011, reason: 'simulated outage' }));
  await powerOn(page);
  await expect(page.getByTestId('connection')).toHaveText(/connecting|reconnecting/);
  await expect(page.getByTestId('pig-state')).toHaveText('Offline');

  await page.getByTestId('wake-word').click();
  await expect(page.getByTestId('log')).toContainText(OFFLINE_REACTION);
  // Tlačítko během reakce by ji jen zastavilo; počkat, až dohraje.
  await expect(page.getByTestId('device-state')).toHaveText('idle, offline');
  await page.getByTestId('device-button').click();
  await expect(page.getByTestId('log')).toContainText('Lokální zvuk „offline“ (bez sítě)');
  await expect(page.getByTestId('device-state')).toHaveText('idle, offline');
  await expect(page.locator('.exchange')).toHaveCount(0);
});

test('standby: the backend closes an idle connection, activation reconnects', async ({ page }) => {
  // SIMULACE úsporného režimu: první spojení po `welcome` zavře „backend“ kódem 4005.
  let first = true;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    if (!first) return;
    first = false;
    server.onMessage((message) => {
      ws.send(message);
      if (typeof message === 'string' && message.includes('"type":"welcome"')) {
        setTimeout(() => {
          void ws.close({ code: 4005, reason: 'idle' });
          void server.close();
        }, 300);
      }
    });
  });
  await connect(page);
  await expect(page.getByTestId('connection')).toHaveText('standby');
  await expect(page.getByTestId('device-state')).toHaveText('idle, standby');
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
  await expect(page.getByTestId('log')).not.toContainText('Lokální zvuk „offline“');

  await page.getByTestId('wake-word').click();
  await expect(page.getByTestId('connection')).toHaveText('connected');
  await expect(page.getByText('Mikrofon je aktivní')).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByTestId('device-button').click();
  await expect(page.locator('.exchange').first()).toHaveClass(/result-completed/);
});

test('simulated connection loss reconnects automatically', async ({ page }) => {
  await connect(page);
  await page.getByTestId('simulate-loss').click();
  await expect(page.getByTestId('log')).toContainText('SIMULACE: výpadek spojení');
  await expect(page.getByTestId('connection')).toHaveText('connected', { timeout: 10_000 });
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
});

test('admin page shows the backend online in mock mode', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByText('online', { exact: true })).toBeVisible();
  await expect(page.getByText('MOCK', { exact: true })).toBeVisible();
});

test('admin page shows the firmware section without a database', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByTestId('firmware')).toContainText('DATABASE_URL');
  await expect(page.getByTestId('firmware-approved')).toHaveText('Žádná verze není potvrzená.');
});

/** Krátce připojí hračku, aby ji administrace znala. */
async function connectToy(id: string): Promise<void> {
  const socket = new WebSocket('ws://127.0.0.1:8790/ws');
  await new Promise<void>((resolve, reject) => {
    socket.onerror = () => reject(new Error('backend is not reachable'));
    socket.onmessage = () => resolve(); // welcome
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          type: 'hello',
          protocol: 1,
          client: { kind: 'device', id, version: '0.3.0' },
          capabilities: ['firmware_update', 'radio'],
        }),
      );
  });
  socket.close();
}

test('admin edits each toy separately and the settings survive a reload', async ({ page }) => {
  await connectToy('atom-0000000000a1');
  await connectToy('atom-0000000000b2');
  await page.goto('/admin');
  const devices = page.getByTestId('devices');
  const toy = (id: string) => devices.locator('details').filter({ hasText: id });
  const first = toy('atom-0000000000a1');
  await first.locator('summary').click();
  await first.getByLabel('Název v administraci').fill('Obývák');
  await first.getByLabel('Hlas', { exact: true }).selectOption({ label: 'MOCK hlas A' });
  await first.getByLabel('Tempo řeči').fill('1.1');
  await first.getByLabel('Výchozí rádio').selectOption('Beat');
  await first.getByLabel('Model odpovědí').selectOption('mock-llm');
  await first.getByLabel('Zrychlený režim (fast mode)').selectOption('Ne');
  await first.getByLabel('Přemýšlení modelu').selectOption('Krátké');
  await first.getByRole('button', { name: 'Uložit' }).click();
  await expect(first.getByRole('status')).toHaveText('Uloženo, platí od další věty.');
  // Název se objeví i u verzí firmwaru.
  await expect(page.getByTestId('firmware')).toContainText('Obývák');

  await page.reload();
  await expect(first.locator('summary')).toContainText('Obývák');
  await first.locator('summary').click();
  await expect(first.getByLabel('Hlas', { exact: true })).toHaveValue('mock-a');
  await expect(first.getByLabel('Tempo řeči')).toHaveValue('1.1');
  await expect(first.getByLabel('Výchozí rádio')).toHaveValue('Beat');
  await expect(first.getByLabel('Model odpovědí')).toHaveValue('mock-llm');
  await expect(first.getByLabel('Zrychlený režim (fast mode)')).toHaveValue('false');
  await expect(first.getByLabel('Přemýšlení modelu')).toHaveValue('low');
  await expect(toy('atom-0000000000b2').locator('summary')).toContainText('Hračka bez názvu');
});

test('admin adds a persona for all toys, edits the common base and the limits', async ({
  page,
}) => {
  await connectToy('atom-0000000000c3');
  await page.goto('/admin');
  const personas = page.getByTestId('personas');
  const persona = (name: string) => personas.locator('details').filter({ hasText: name });
  await expect(personas.locator('details').first()).toContainText('Secret Santy');
  await personas.getByRole('button', { name: 'Přidat osobnost' }).click();
  const added = persona('Nová osobnost');
  await added.getByLabel('Název').fill('Zuzka');
  await added.getByLabel('Jména pro přepnutí hlasem').fill('ahoj');
  await added.getByLabel('Popis osobnosti').fill('Jsi zvědavá veverka.');
  await added.getByLabel('Nejdelší odpověď (znaků)').fill('800');
  await added.getByRole('button', { name: 'Uložit' }).click();
  await expect(added.locator('.error-text')).toContainText('„ahoj“ nejde použít');
  await added.getByLabel('Jména pro přepnutí hlasem').fill('Zuzka, Zuzana');
  await added.getByRole('button', { name: 'Uložit' }).click();
  const zuzka = persona('„já jsem Zuzka“ / „já jsem Zuzana“');
  await expect(zuzka).toBeVisible();

  // Hned jde vybrat u hračky.
  const toy = page
    .getByTestId('devices')
    .locator('details')
    .filter({ hasText: 'atom-0000000000c3' });
  if ((await toy.getAttribute('open')) === null) await toy.locator('summary').click();
  await toy.getByLabel('Osobnost', { exact: true }).selectOption({ label: 'Zuzka' });
  await toy.getByRole('button', { name: 'Uložit' }).click();
  await expect(toy.getByRole('status')).toBeVisible();

  const base = persona('Společný základ');
  await base.locator('summary').click();
  await base.getByLabel('Text pro všechny osobnosti').fill('Máš ráda oříšky.');
  await base.getByRole('button', { name: 'Uložit' }).click();
  await expect(base.getByRole('status')).toBeVisible();
  const limits = page.getByTestId('shared-limits');
  await limits.getByLabel('Výměn za minutu').fill('30');
  await limits.getByRole('button', { name: 'Uložit' }).click();
  await expect(limits.getByRole('status')).toBeVisible();

  await page.reload();
  await expect(limits.getByLabel('Výměn za minutu')).toHaveValue('30');
  await base.locator('summary').click();
  await expect(base.getByLabel('Text pro všechny osobnosti')).toHaveValue('Máš ráda oříšky.');
  await zuzka.locator('summary').click();
  await expect(zuzka.getByLabel('Popis osobnosti')).toHaveValue('Jsi zvědavá veverka.');
  await expect(zuzka.getByLabel('Nejdelší odpověď (znaků)')).toHaveValue('800');
  await zuzka.getByRole('button', { name: 'Smazat' }).click();
  await zuzka.getByRole('button', { name: 'Opravdu smazat' }).click();
  await expect(zuzka).toHaveCount(0);
});

test('admin page shows daily usage and the simulator that connected', async ({ page }) => {
  await connect(page);
  await page.getByTestId('test-tone').click();
  await expect(page.locator('.exchange').first()).toHaveClass(/result-completed/);
  await page.goto('/admin');
  await expect(page.getByTestId('budget')).toContainText(/[1-9]\d* \/ 200/);
  await expect(page.getByTestId('clients')).toContainText('sim-');
  // Rychlost: součet fází je vidět v pruhu i v tabulce.
  const speed = page.getByTestId('speed');
  await expect(speed.getByRole('img').first()).toHaveAttribute('aria-label', /Přepis 0,0\d s/);
  await expect(speed).toContainText('Simulátor');
  await speed.getByText('Poslední výměny').click();
  await expect(speed.getByText('v pořádku').first()).toBeVisible();
});

test('simulator settings survive a reload', async ({ page }) => {
  await page.goto('/simulator');
  await page.getByTestId('volume').fill('40');
  await expect(page.getByText('40 %')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('volume')).toHaveValue('40');
});

test('the public squirrel guide has no links to protected pages', async ({ page }) => {
  await page.goto('/veverka');
  await expect(page.getByRole('heading', { name: 'Jak na veverku' })).toBeVisible();
  await expect(page.getByText('Morce-XXXX').first()).toBeVisible();
  await expect(page.locator('a[href^="/"]')).toHaveCount(0);
});
