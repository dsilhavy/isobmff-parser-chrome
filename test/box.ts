import type { ParsedIsoBox } from '@svta/cml-iso-bmff';
import { setExtent } from '../src/extent';

/**
 * A synthetic parsed box. `size` (default 8) and `largesize` set its extent, as a reader would (`src/extent.ts`);
 * `offset` sets where it starts in the segment.
 */
export const box = (type: string, { size = 8, largesize, offset = 0, ...fields }: Record<string, unknown> = {}, boxes?: unknown[]): ParsedIsoBox => {
  const b = { type, ...fields, ...(boxes ? { boxes } : {}) };
  setExtent(b, { offset: offset as number, size: (largesize ?? size) as number, headerSize: largesize === undefined ? 8 : 16 });
  return b as unknown as ParsedIsoBox;
};
