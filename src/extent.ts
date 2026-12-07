import type { IsoBoxReadCursor, ParsedIsoBox } from '@svta/cml-iso-bmff';

/**
 * Where a box sits in the bytes it was read from. The library's box objects carry only `type` and fields
 * (cml-iso-bmff 2.x), so the readers record each box's extent here.
 */
export interface Extent {
  /** First byte of the box header, relative to the start of the parsed input. */
  offset: number;
  /** Complete box size, header included. */
  size: number;
  /** 8, 16 with `largesize`; 16 more for a `uuid` box. */
  headerSize: number;
  /** Message of a reader that failed: the box is kept raw. */
  error?: string;
}

type Reader = (cursor: IsoBoxReadCursor, type: string) => { type: string } | undefined;

const extents = new WeakMap<object, Extent>();

/** Extent of a box parsed by `readBoxes` (`src/readers.ts`); a zero extent for boxes built elsewhere (tests). */
export const extentOf = (box: ParsedIsoBox): Extent => extents.get(box) ?? { offset: 0, size: 0, headerSize: 8 };

/** Sets the extent of `box`, for boxes built outside a reader (tests, synthetic boxes). */
export const setExtent = (box: object, extent: Extent): void => void extents.set(box, extent);

/** Wraps each reader so it records the extent of its box; a reader that throws leaves the box raw with the error. */
export function trackReaders(readers: Record<string, Reader>): Record<string, Reader> {
  const out: Record<string, Reader> = {};
  for (const [key, read] of Object.entries(readers)) {
    out[key] = (cursor, type) => {
      const offset = cursor.start;
      const size = cursor.end - cursor.start;
      const headerSize = cursor.pos - cursor.start + (type === 'uuid' ? 16 : 0);
      let box: { type: string } | undefined;
      let error: string | undefined;
      try {
        box = read(cursor, type);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        box = { type, bytes: new Uint8Array(cursor.view.buffer, cursor.view.byteOffset + offset, size), headerSize } as { type: string };
      }
      if (box) extents.set(box, { offset, size, headerSize, error });
      return box;
    };
  }
  return out;
}

/** Records the extent of the raw boxes (no reader) below `boxes`, from their bytes, which share memory with `input`. */
export function trackRawBoxes(boxes: ParsedIsoBox[], input: Uint8Array, children: (box: ParsedIsoBox) => ParsedIsoBox[]): void {
  for (const box of boxes) {
    if (!extents.has(box) && 'bytes' in box && box.bytes instanceof Uint8Array) {
      extents.set(box, { offset: box.bytes.byteOffset - input.byteOffset, size: box.bytes.byteLength, headerSize: box.headerSize ?? 8 });
    }
    trackRawBoxes(children(box), input, children);
  }
}
