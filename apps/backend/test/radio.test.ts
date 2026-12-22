import { afterEach, describe, expect, it } from 'vitest';
import { PlayRadioSchema } from '@guineaipig/protocol';
import { detectCommand } from '../src/commands.js';
import { DEFAULT_STATION, RADIO_REPLIES, STATIONS, detectRadio } from '../src/radio.js';
import type { RunningServer } from '../src/server.js';
import { start, TestClient } from './helpers.js';

/** Název stanice, `unknown`, `list`, nebo undefined. */
function heard(text: string): string | undefined {
  const request = detectRadio(text);
  return request?.type === 'play' ? request.station.name : request?.type;
}

describe('radio command', () => {
  it.each([
    ['Pusť rádio Beat!', 'Beat'],
    ['Pusť rádio Bít.', 'Beat'],
    ['Ahoj, zapni mi prosím rádio Beat.', 'Beat'],
    ['Rádio Beat', 'Beat'],
    ['Pusť Radiožurnál.', 'Radiožurnál'],
    ['Pusť mi Evropu 2', 'Evropa 2'],
    ['Zapni Evropu dva.', 'Evropa 2'],
    ['Nalaď Frekvenci 1', 'Frekvence 1'],
    ['Pusť Country rádio', 'Country'],
    ['Pusť D-dur', 'D-dur'],
    ['Pusť Český rozhlas Dvojku', 'Dvojka'],
    ['Pusť rádio Classic Praha', 'Classic Praha'],
    ['Dej tam rádio', DEFAULT_STATION.name],
    ['Chci rádio Pohádka', 'Pohádka'],
    ['Pusť nějakou hudbu', 'Color'],
    ['Pusť rádio.', DEFAULT_STATION.name],
    ['Chci poslouchat rádio', DEFAULT_STATION.name],
    ['Pusť Český rozhlas', DEFAULT_STATION.name],
    ['Pusť rádio Kosmos', 'unknown'],
    ['Jaká rádia umíš?', 'list'],
    ['Jaké znáš stanice?', 'list'],
  ])('%s → %s', (text, expected) => {
    expect(heard(text)).toBe(expected);
    expect(detectCommand(text)).toBeUndefined();
  });

  it.each([
    'Chci pohádku.',
    'Dej mi pohodu.',
    'Zahraj mi písničku.',
    'Nepouštěj rádio.',
    'Vypni rádio.',
    'Proč hraje rádio Beat?',
    'Kdo vymyslel rádio?',
    'Beat',
    'Pusť mě.',
    'Včera jsem v autě poslouchal rádio a potom jsme si pustili ještě jinou stanici.',
    '',
  ])('goes to the LLM: %s', (text) => {
    expect(heard(text)).toBeUndefined();
  });

  it('every station is a valid message and every alias is unique', () => {
    for (const { name, url } of STATIONS) {
      const message = { type: 'play_radio', exchangeId: 'a1', name, url };
      expect(PlayRadioSchema.safeParse(message).success, name).toBe(true);
    }
    const aliases = STATIONS.flatMap((station) => station.aliases);
    expect(new Set(aliases).size).toBe(aliases.length);
  });
});

describe('radio exchange', () => {
  let server: RunningServer | undefined;
  let client: TestClient | undefined;
  afterEach(async () => {
    client?.close();
    await server?.close();
    server = client = undefined;
  });

  async function say(transcript: string, capabilities?: string[]) {
    let chatCalls = 0;
    const spoken: string[] = [];
    server = await start(
      {},
      {},
      {
        stt: { name: 'stt', transcribe: () => Promise.resolve(transcript) },
        chat: { name: 'chat', reply: () => Promise.resolve(`${++chatCalls}`) },
        tts: {
          name: 'tts',
          async *synthesize(text) {
            spoken.push(text);
            yield await Promise.resolve(new Int16Array(1600));
          },
        },
      },
    );
    client = await TestClient.connect(server.port);
    client.hello(capabilities ? { capabilities } : {});
    await client.next('welcome');
    client.utterance('r1', 800);
    const end = await client.next('response_end');
    expect(end).toMatchObject({ exchangeId: 'r1', reason: 'completed' });
    expect(chatCalls).toBe(0);
    return { messages: client.messages(), bytes: client.binaryBytes(), spoken };
  }

  it('sends only the stream address', async () => {
    const { messages, bytes, spoken } = await say('Pusť rádio Beat!', ['radio']);
    expect(messages.find((m) => m.type === 'play_radio')).toEqual({
      type: 'play_radio',
      exchangeId: 'r1',
      name: 'Beat',
      url: 'https://icecast2.play.cz/beat128aac',
    });
    expect(bytes).toBe(0);
    expect(spoken).toEqual([]);
  });

  it.each([
    ['Pusť rádio Kosmos', ['radio'], RADIO_REPLIES.unknown],
    ['Jaká rádia umíš?', ['radio'], RADIO_REPLIES.list],
    ['Pusť rádio Beat!', undefined, RADIO_REPLIES.unsupported],
    ['Jaká rádia umíš?', ['firmware_update'], RADIO_REPLIES.unsupported],
  ])('answers aloud: %s with %j', async (transcript, capabilities, reply) => {
    const { messages, bytes, spoken } = await say(transcript, capabilities);
    expect(messages.some((m) => m.type === 'play_radio')).toBe(false);
    expect(messages.find((m) => m.type === 'response_start')).toMatchObject({ text: reply });
    expect(spoken).toEqual([reply]);
    expect(bytes).toBe(3200);
  });
});
