import { z } from 'zod';
import { PROTOCOL_VERSION } from './constants.js';
import { ClientMessageSchema, ServerMessageSchema } from './messages.js';

/** JSON Schema protokolu pro klienty mimo TypeScript (firmware). */
export function buildJsonSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `GuineAIPig protocol v${PROTOCOL_VERSION}`,
    description: 'Generated from packages/protocol/src/messages.ts. Do not edit by hand.',
    $defs: {
      ClientMessage: z.toJSONSchema(ClientMessageSchema, { target: 'draft-2020-12', io: 'input' }),
      ServerMessage: z.toJSONSchema(ServerMessageSchema, { target: 'draft-2020-12', io: 'input' }),
    },
  };
}
