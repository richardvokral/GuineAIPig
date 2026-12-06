import type { Config } from '../config.js';
import { createMockProviders } from './mock.js';
import type { Providers } from './types.js';

export function createProviders(config: Config): Providers {
  switch (config.mode) {
    case 'mock':
      return createMockProviders(config.mockLatencyMs);
    case 'live':
      throw new Error('Live AI providers are not implemented yet');
  }
}
