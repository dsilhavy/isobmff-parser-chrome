/**
 * Hand-built init and media segments for the unit tests and the browser tests. Each segment is written from a
 * box tree, so the builder knows where every box lands: `layout` is the expected offset and size of each box,
 * found without the library.
 */

export const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
export const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
export const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
export const full = (version: number, flags: number) => [version, ...u32(flags).slice(1)];
export const uuidBytes = (hex: string) => hex.replace(/-/g, '').match(/../g)!.map((h) => parseInt(h, 16));

export interface Node {
  type: string;
  body: number[]; // fields, before the children
  children: Node[];
  largesize?: boolean; // 64-bit size after the type
}

/** A box: fields (byte arrays, joined) and child boxes, in that order. */
export const box = (type: string, ...parts: (number[] | Node)[]): Node => ({
  type,
  body: parts.filter((p): p is number[] => Array.isArray(p)).flat(),
  children: parts.filter((p): p is Node => !Array.isArray(p)),
});

export interface Placed {
  path: string; // types from the top, e.g. `moof/traf/trun`
  type: string;
  depth: number;
  offset: number;
  size: number;
  headerSize: number;
}

export interface Built {
  bytes: Uint8Array<ArrayBuffer>;
  /** Every box in depth-first order, as the tree pane lists them. */
  layout: Placed[];
  at(path: string): Placed;
}

/** Header (8, or 16 with largesize) plus body plus children; a uuid box has its usertype in the body. */
const sizeOf = (n: Node): number => (n.largesize ? 16 : 8) + n.body.length + n.children.reduce((s, c) => s + sizeOf(c), 0);

/** Serialises `nodes` and records where each box is. */
export function build(nodes: Node[]): Built {
  const out: number[] = [];
  const layout: Placed[] = [];
  const write = (n: Node, prefix: string, depth: number) => {
    const size = sizeOf(n);
    const offset = out.length;
    const headerSize = (n.largesize ? 16 : 8) + (n.type === 'uuid' ? 16 : 0);
    const path = `${prefix}${n.type}`;
    layout.push({ path, type: n.type, depth, offset, size, headerSize });
    if (n.largesize) out.push(...u32(1), ...ascii(n.type), ...u64(size));
    else out.push(...u32(size), ...ascii(n.type));
    out.push(...n.body);
    for (const c of n.children) write(c, `${path}/`, depth + 1);
  };
  for (const n of nodes) write(n, '', 0);
  return {
    bytes: new Uint8Array(out),
    layout,
    at: (path) => {
      const p = layout.find((l) => l.path === path);
      if (!p) throw new Error(`no box at ${path}`);
      return p;
    },
  };
}

export const WIDEVINE = 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
export const KID = '0123456789abcdef0123456789abcdef';
export const KID_UUID = '01234567-89ab-cdef-0123-456789abcdef';
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

export const psshBox = () => box('pssh', full(1, 0), uuidBytes(WIDEVINE), u32(1), uuidBytes(KID), u32(0));
export const sinfBox = () =>
  box('sinf', box('frma', ascii('avc1')), box('schm', full(0, 0), ascii('cenc'), u32(0x10000)), box('schi', box('tenc', full(0, 0), [0, 0, 1, 8], uuidBytes(KID))));

/** An AVCDecoderConfigurationRecord with no parameter sets; `broken` cuts it after two bytes, so its reader fails. */
const avcC = (broken: boolean) => box('avcC', broken ? [1, 0x64] : [1, 0x64, 0x00, 0x1f, 0xff, 0xe0, 0x00]);

const avc1 = (broken: boolean) =>
  box('avc1', Array(6).fill(0), u16(1), Array(16).fill(0), u16(1920), u16(1080), u32(0x480000), u32(0x480000), u32(0), u16(1), Array(32).fill(0), u16(24), u16(0xffff), avcC(broken));

export interface InitOptions {
  brokenAvcC?: boolean; // a configuration record its reader cannot read
}

/** Init segment: ftyp, then moov with one AVC video track, mvex and a Widevine pssh. */
export function initSegment({ brokenAvcC = false }: InitOptions = {}): Built {
  return build([
    box('ftyp', ascii('iso6'), u32(0), ascii('iso6'), ascii('dash')),
    box(
      'moov',
      box('mvhd', full(0, 0), u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), u16(0), Array(8).fill(0), MATRIX, Array(24).fill(0), u32(2)),
      box(
        'trak',
        box('tkhd', full(0, 3), u32(0), u32(0), u32(1), u32(0), u32(0), Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(1920 << 16), u32(1080 << 16)),
        box(
          'mdia',
          box('mdhd', full(0, 0), u32(0), u32(0), u32(90000), u32(0), u16(0x55c4), u16(0)),
          box('hdlr', full(0, 0), u32(0), ascii('vide'), Array(12).fill(0), ascii('video'), [0]),
          box(
            'minf',
            box('vmhd', full(0, 1), u16(0), Array(6).fill(0)),
            box('dinf', box('dref', full(0, 0), u32(1), box('url ', full(0, 1)))),
            box(
              'stbl',
              box('stsd', full(0, 0), u32(1), avc1(brokenAvcC)),
              box('stts', full(0, 0), u32(0)),
              box('stsc', full(0, 0), u32(0)),
              box('stsz', full(0, 0), u32(0), u32(0)),
              box('stco', full(0, 0), u32(0)),
            ),
          ),
        ),
      ),
      box('mvex', box('trex', full(0, 0), u32(1), u32(1), u32(0), u32(0), u32(0))),
      psshBox(),
    ),
  ]);
}

/** AVC samples, 4-byte NAL lengths: an IDR slice with slice_type 7 (I), a non-IDR slice with slice_type 5 (P). */
export const SAMPLES = [
  [0, 0, 0, 2, 0x65, 0x88],
  [0, 0, 0, 2, 0x41, 0x98],
];

export interface MediaOptions {
  mdatExtra?: number; // bytes in the mdat that no sample references
  sidxShort?: number; // bytes the sidx reference leaves out
  largesize?: boolean; // mdat with a 64-bit size
}

/** Media segment: styp, sidx, moof (mfhd, traf with tfhd, tfdt, trun, a raw uuid box), mdat. */
export function mediaSegment({ mdatExtra = 0, sidxShort = 0, largesize = false }: MediaOptions = {}): Built {
  const mdat: Node = { ...box('mdat', [...SAMPLES.flat(), ...Array(mdatExtra).fill(0)]), largesize };
  const moof = (dataOffset: number) =>
    box(
      'moof',
      box('mfhd', full(0, 0), u32(1)),
      box(
        'traf',
        box('tfhd', full(0, 0x020000), u32(1)),
        box('tfdt', full(1, 0), u64(90000)),
        box('trun', full(0, 0x000301), u32(2), u32(dataOffset), ...SAMPLES.map((s) => [...u32(3000), ...u32(s.length)])),
        box('uuid', uuidBytes('a2394f52-5a9b-4f14-a244-6c427c648df4'), [1, 2, 3, 4]), // no reader: raw
      ),
    );
  const mdatHeader = largesize ? 16 : 8;
  const moofSize = sizeOf(moof(0));
  const sap = ((1 << 31) | (1 << 28)) >>> 0; // starts_with_SAP, SAP type 1
  const sidx = box('sidx', full(0, 0), u32(1), u32(90000), u32(90000), u32(0), u16(0), u16(1), u32(moofSize + sizeOf(mdat) - sidxShort), u32(6000), u32(sap));
  return build([box('styp', ascii('msdh'), u32(0), ascii('msdh'), ascii('msix')), sidx, moof(moofSize + mdatHeader), mdat]);
}
