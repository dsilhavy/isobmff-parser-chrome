import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ParsedIsoBox, ProtectionSystemSpecificHeaderBox, TrackEncryptionBox, TrackRunBox } from '@svta/cml-iso-bmff';
import { childrenOf, findBox } from '../src/boxes';
import { parseSegment, type Segment } from '../src/capture';
import { warningsOf } from '../src/checks';
import { dashIssues } from '../src/dash-checks';
import { parseInitData } from '../src/eme/parse/initdata';
import { extentOf } from '../src/extent';
import { derived, fieldOffsets } from '../src/field-model';
import { trunSamples } from '../src/samples';

/**
 * Real bytes through `parseSegment` into what the panel shows: the tree sizes, the hex ranges of the fields pane,
 * the trun sample offsets, the mdat/sidx checks and the DRM views all rest on `extentOf` (cml-iso-bmff 2.x boxes
 * carry no size or offset).
 */

// ---------- byte builders ----------

const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const full = (version: number, flags: number) => [version, ...u32(flags).slice(1)];
const box = (type: string, ...parts: number[][]): number[] => {
  const payload = parts.flat();
  return [...u32(8 + payload.length), ...ascii(type), ...payload];
};
const uuidBytes = (hex: string) => hex.replace(/-/g, '').match(/../g)!.map((h) => parseInt(h, 16));

const WIDEVINE = 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
const KID = '0123456789abcdef0123456789abcdef';
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

const pssh = box('pssh', full(1, 0), uuidBytes(WIDEVINE), u32(1), uuidBytes(KID), u32(0));
const sinf = box('sinf', box('frma', ascii('avc1')), box('schm', full(0, 0), ascii('cenc'), u32(0x10000)), box('schi', box('tenc', full(0, 0), [0, 0, 1, 8], uuidBytes(KID))));
const avcC = box('avcC', [1, 0x64, 0x00, 0x1f, 0xff, 0xe0, 0x00]);
const avc1 = box('avc1', Array(6).fill(0), u16(1), Array(16).fill(0), u16(1920), u16(1080), u32(0x480000), u32(0x480000), u32(0), u16(1), Array(32).fill(0), u16(24), u16(0xffff), avcC);

const initBytes = (): number[] => [
  ...box('ftyp', ascii('iso6'), u32(0), ascii('iso6'), ascii('dash')),
  ...box(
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
          box('stbl', box('stsd', full(0, 0), u32(1), avc1), box('stts', full(0, 0), u32(0)), box('stsc', full(0, 0), u32(0)), box('stsz', full(0, 0), u32(0), u32(0)), box('stco', full(0, 0), u32(0))),
        ),
      ),
    ),
    box('mvex', box('trex', full(0, 0), u32(1), u32(1), u32(0), u32(0), u32(0))),
    pssh,
  ),
];

/** AVC samples, 4-byte NAL lengths: an IDR slice with slice_type 7 (I), a non-IDR slice with slice_type 5 (P). */
const SAMPLES = [
  [0, 0, 0, 2, 0x65, 0x88],
  [0, 0, 0, 2, 0x41, 0x98],
];

interface MediaOptions {
  mdatExtra?: number; // bytes in the mdat that no sample references
  sidxShort?: number; // bytes the sidx reference leaves out
  largesize?: boolean; // mdat with a 64-bit size
  prefix?: number; // bytes before the segment in its ArrayBuffer
}

const mediaBytes = ({ mdatExtra = 0, sidxShort = 0, largesize = false }: MediaOptions = {}): number[] => {
  const payload = [...SAMPLES.flat(), ...Array(mdatExtra).fill(0)];
  const mdat = largesize ? [...u32(1), ...ascii('mdat'), ...u64(16 + payload.length), ...payload] : box('mdat', payload);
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
  const moofBytes = moof(moof(0).length + (mdat.length - payload.length));
  const sap = (1 << 31) | (1 << 28); // starts_with_SAP, SAP type 1
  const sidx = box('sidx', full(0, 0), u32(1), u32(90000), u32(90000), u32(0), u16(0), u16(1), u32(moofBytes.length + mdat.length - sidxShort), u32(6000), u32(sap >>> 0));
  return [...box('styp', ascii('msdh'), u32(0), ascii('msdh'), ascii('msix')), ...sidx, ...moofBytes, ...mdat];
};

/** Parses `bytes` as the capture does; `prefix` puts the segment at a non-zero byteOffset of its buffer. */
const parse = (bytes: number[], prefix = 0): Segment => {
  const buffer = new Uint8Array(prefix + bytes.length);
  buffer.set(bytes, prefix);
  const segment = parseSegment({ url: 'https://a/seg.m4s', time: 0, bytes: buffer.subarray(prefix) as Uint8Array<ArrayBuffer> });
  assert.equal(segment.error, undefined);
  return segment;
};

const walk = (boxes: ParsedIsoBox[], visit: (box: ParsedIsoBox, parent?: ParsedIsoBox) => void, parent?: ParsedIsoBox) => {
  for (const b of boxes) {
    visit(b, parent);
    walk(childrenOf(b), visit, b);
  }
};

const read = (bytes: Uint8Array, at: number, type: string): number | string | undefined => {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (type) {
    case 'u8':
      return dv.getUint8(at);
    case 'u16':
      return dv.getUint16(at);
    case 'u24':
      return (dv.getUint8(at) << 16) | dv.getUint16(at + 1);
    case 'u32':
      return dv.getUint32(at);
    case 'i32':
      return dv.getInt32(at);
    case 'u64':
      return Number(dv.getBigUint64(at));
    default:
      return undefined;
  }
};

/** Fields the library decodes from fixed point (2.x), so their bytes are not their value. */
const FIXED_POINT = new Set(['rate', 'volume', 'width', 'height']);

// ---------- tree: sizes and nesting ----------

for (const [name, bytes] of [['init', initBytes()], ['media', mediaBytes()]] as const) {
  test(`${name} segment: each box lies inside its parent, children fill containers, top level fills the segment`, () => {
    const segment = parse([...bytes]);
    let end = 0;
    for (const b of segment.boxes) {
      assert.equal(extentOf(b).offset, end, `${b.type} starts where the previous box ends`);
      end += extentOf(b).size;
    }
    assert.equal(end, bytes.length);
    walk(segment.boxes, (b) => {
      const { offset, size, headerSize } = extentOf(b);
      assert.ok(size >= headerSize, `${b.type} has its header`);
      const kids = childrenOf(b);
      if (!kids.length) return;
      for (const k of kids) {
        const e = extentOf(k);
        assert.ok(e.offset >= offset + headerSize && e.offset + e.size <= offset + size, `${k.type} inside ${b.type}`);
      }
      // a plain container's children start right after its header and end with it
      if (['moov', 'trak', 'mdia', 'minf', 'dinf', 'stbl', 'mvex', 'moof', 'traf', 'sinf', 'schi'].includes(b.type)) {
        assert.equal(extentOf(kids[0]).offset, offset + headerSize, `first child of ${b.type}`);
        const last = extentOf(kids.at(-1)!);
        assert.equal(last.offset + last.size, offset + size, `last child of ${b.type}`);
      }
    });
  });

  test(`${name} segment: each field range of the hex view addresses the bytes of its value, also at a buffer offset`, () => {
    const segment = parse([...bytes], 5);
    let checked = 0;
    walk(segment.boxes, (b) => {
      const { offset, size, headerSize } = extentOf(b);
      const fields = b as unknown as Record<string, unknown>;
      for (const r of fieldOffsets(b)) {
        assert.ok(r.end <= size, `${b.type}.${r.key} within the box`);
        const raw = read(segment.bytes, offset + r.start, r.type);
        if (r.key === 'size') assert.equal(raw, headerSize === 16 ? 1 : size, `${b.type} size field`);
        else if (r.key === 'type') assert.equal(String.fromCharCode(...segment.bytes.subarray(offset + 4, offset + 8)), b.type);
        else if (typeof fields[r.key] === 'number' && raw !== undefined && !FIXED_POINT.has(r.key)) {
          assert.equal(raw, fields[r.key], `${b.type}.${r.key} at bytes ${r.start}–${r.end - 1}`);
          checked++;
        }
      }
    });
    assert.ok(checked > 10, `${checked} fields compared`);
  });
}

// ---------- boxes the panel shows ----------

test('dref entry url: a child box of dref, 12 bytes, version/flags in the field map', () => {
  const segment = parse(initBytes());
  const dref = findBox(segment.boxes, 'dref')!;
  const url = findBox(segment.boxes, 'url ')!;
  assert.deepEqual(childrenOf(dref), [url]);
  assert.equal(extentOf(url).size, 12);
  assert.equal(extentOf(url).offset, extentOf(dref).offset + 16);
  assert.deepEqual(fieldOffsets(url).map((r) => r.key), ['size', 'type', 'version', 'flags']);
});

test('raw uuid box: 24-byte header, usertype in the field map', () => {
  const segment = parse(mediaBytes());
  const uuid = findBox(segment.boxes, 'uuid')!;
  assert.deepEqual([extentOf(uuid).size, extentOf(uuid).headerSize], [28, 24]);
  assert.deepEqual(fieldOffsets(uuid).map((r) => [r.key, r.start, r.end]), [['size', 0, 4], ['type', 4, 8], ['usertype', 8, 24]]);
});

test('trun samples: offsets in the mdat payload and slice types from those bytes', () => {
  for (const largesize of [false, true]) {
    const segment = parse(mediaBytes({ largesize }));
    const moof = findBox(segment.boxes, 'moof')!;
    const traf = findBox([moof], 'traf')!;
    const trun = findBox([traf], 'trun') as unknown as TrackRunBox;
    const mdat = extentOf(findBox(segment.boxes, 'mdat')!);
    const samples = trunSamples(segment, moof, traf, trun, {}, { kind: 'avc', nalLengthSize: 4 });
    assert.deepEqual(samples.map((s) => s.offset), [mdat.offset + mdat.headerSize, mdat.offset + mdat.headerSize + 6]);
    assert.deepEqual(samples.map((s) => s.slice), ['I', 'P']);
  }
});

test('mdat check: payload against the trun sample sizes, with an 8- and a 16-byte header', () => {
  const mdatWarning = (s: Segment) => warningsOf(s).filter((w) => w.includes('trun samples sum'));
  assert.deepEqual(mdatWarning(parse(mediaBytes())), []);
  assert.deepEqual(mdatWarning(parse(mediaBytes({ largesize: true }))), []);
  assert.equal(mdatWarning(parse(mediaBytes({ mdatExtra: 3 }))).length, 1);
  assert.match(mdatWarning(parse(mediaBytes({ mdatExtra: 3 })))[0], /mdat 15 B, trun samples sum to 12 B/);
  const big = findBox(parse(mediaBytes({ largesize: true })).boxes, 'mdat')!;
  assert.equal(extentOf(big).headerSize, 16);
  assert.deepEqual(fieldOffsets(big).slice(0, 3).map((r) => [r.key, r.start, r.end]), [['size', 0, 4], ['type', 4, 8], ['largesize', 8, 16]]);
});

test('sidx coverage: the first sidx documents the whole segment from the box sizes', () => {
  const coverage = (s: Segment) => dashIssues(s).filter((i) => i.id === 'dash.sidx-coverage');
  assert.deepEqual(coverage(parse(mediaBytes())), []);
  assert.deepEqual(coverage(parse(mediaBytes({ largesize: true }))), []);
  const short = coverage(parse(mediaBytes({ sidxShort: 5 })));
  assert.equal(short.length, 1);
  assert.match(short[0].summary ?? '', /documents \d+ of \d+ bytes/);
});

// ---------- DRM ----------

test('pssh and tenc: system name and KIDs from the Uint8Array fields of a parsed segment', () => {
  const segment = parse([...initBytes(), ...sinf]);
  const p = findBox(segment.boxes, 'pssh') as unknown as ProtectionSystemSpecificHeaderBox;
  const tenc = findBox(segment.boxes, 'tenc') as unknown as TrackEncryptionBox;
  assert.equal(derived('systemId', p.systemId, undefined), `Widevine · ${WIDEVINE}`);
  assert.equal(derived('kid', p.kid, undefined), '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(derived('defaultKid', tenc.defaultKid, undefined), '01234567-89ab-cdef-0123-456789abcdef');
});

test('DRM init data: pssh and sinf trees with box sizes', () => {
  const cenc = parseInitData('cenc', new Uint8Array(pssh));
  assert.match(cenc.title, /1 pssh \(Widevine\)/);
  assert.deepEqual(cenc.nodes[0].children?.find((n) => n.label === 'KID')?.value, '01234567-89ab-cdef-0123-456789abcdef');
  const s = parseInitData('sinf', new Uint8Array(sinf));
  assert.equal(s.nodes[0].label, 'sinf');
  assert.equal(s.nodes[0].value, `${sinf.length} B`);
  assert.deepEqual(s.nodes[0].children?.map((n) => [n.label, n.value]), [
    ['frma', '12 B'],
    ['schm', '20 B'],
    ['schi', '40 B'],
  ]);
});
