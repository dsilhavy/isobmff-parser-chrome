import { readBytes, readUint24, readUint8, type IsoBoxReadCursor } from '@svta/cml-iso-bmff';

/** Reads the readers repeat, on top of the field functions of the library's read cursor. */

/** Bytes left in the box. */
export const left = (c: IsoBoxReadCursor) => c.end - c.pos;

/** The rest of the box, as a view of the input. */
export const rest = (c: IsoBoxReadCursor) => readBytes(c, left(c));

/** FullBox header (ISO/IEC 14496-12 4.2): version and flags. */
export const fullBox = (c: IsoBoxReadCursor) => ({ version: readUint8(c), flags: readUint24(c) });
