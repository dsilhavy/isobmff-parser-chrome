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
import { initSegment, KID_UUID, mediaSegment, psshBox, sinfBox, build, WIDEVINE, type Built } from './fixtures/segments';

/**
 * Real bytes through `parseSegment` into what the panel shows: the tree sizes, the hex ranges of the fields pane,
 * the trun sample offsets, the mdat/sidx checks and the DRM views all rest on `extentOf` (cml-iso-bmff 2.x boxes
 * carry no size or offset).
 */

/** Parses `bytes` as the capture does; `prefix` puts the segment at a non-zero byteOffset of its buffer. */
const parse = (built: Built | Uint8Array, prefix = 0): Segment => {
  const bytes = built instanceof Uint8Array ? built : built.bytes;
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

test('extentOf matches where the builder wrote each box, for every box of both segments and every mdat header', () => {
  for (const built of [initSegment(), mediaSegment(), mediaSegment({ largesize: true })]) {
    const placed: string[] = [];
    walk(parse(built).boxes, (b) => {
      const { offset, size, headerSize } = extentOf(b);
      placed.push(`${b.type} ${offset} ${size} ${headerSize}`);
    });
    assert.deepEqual(placed, built.layout.map((l) => `${l.type} ${l.offset} ${l.size} ${l.headerSize}`));
  }
});

for (const [name, built] of [['init', initSegment()], ['media', mediaSegment()]] as const) {
  const bytes = built.bytes;
  test(`${name} segment: each box lies inside its parent, children fill containers, top level fills the segment`, () => {
    const segment = parse(built);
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
    const segment = parse(built, 5);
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
  const segment = parse(initSegment());
  const dref = findBox(segment.boxes, 'dref')!;
  const url = findBox(segment.boxes, 'url ')!;
  assert.deepEqual(childrenOf(dref), [url]);
  assert.equal(extentOf(url).size, 12);
  assert.equal(extentOf(url).offset, extentOf(dref).offset + 16);
  assert.deepEqual(fieldOffsets(url).map((r) => r.key), ['size', 'type', 'version', 'flags']);
});

test('raw uuid box: 24-byte header, usertype in the field map', () => {
  const segment = parse(mediaSegment());
  const uuid = findBox(segment.boxes, 'uuid')!;
  assert.deepEqual([extentOf(uuid).size, extentOf(uuid).headerSize], [28, 24]);
  assert.deepEqual(fieldOffsets(uuid).map((r) => [r.key, r.start, r.end]), [['size', 0, 4], ['type', 4, 8], ['usertype', 8, 24]]);
});

test('trun samples: offsets in the mdat payload and slice types from those bytes', () => {
  for (const largesize of [false, true]) {
    const segment = parse(mediaSegment({ largesize }));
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
  assert.deepEqual(mdatWarning(parse(mediaSegment())), []);
  assert.deepEqual(mdatWarning(parse(mediaSegment({ largesize: true }))), []);
  assert.equal(mdatWarning(parse(mediaSegment({ mdatExtra: 3 }))).length, 1);
  assert.match(mdatWarning(parse(mediaSegment({ mdatExtra: 3 })))[0], /mdat 15 B, trun samples sum to 12 B/);
  const big = findBox(parse(mediaSegment({ largesize: true })).boxes, 'mdat')!;
  assert.equal(extentOf(big).headerSize, 16);
  assert.deepEqual(fieldOffsets(big).slice(0, 3).map((r) => [r.key, r.start, r.end]), [['size', 0, 4], ['type', 4, 8], ['largesize', 8, 16]]);
});

test('sidx coverage: the first sidx documents the whole segment from the box sizes', () => {
  const coverage = (s: Segment) => dashIssues(s).filter((i) => i.id === 'dash.sidx-coverage');
  assert.deepEqual(coverage(parse(mediaSegment())), []);
  assert.deepEqual(coverage(parse(mediaSegment({ largesize: true }))), []);
  const short = coverage(parse(mediaSegment({ sidxShort: 5 })));
  assert.equal(short.length, 1);
  assert.match(short[0].summary ?? '', /documents \d+ of \d+ bytes/);
});

// ---------- DRM ----------

test('pssh and tenc: system name and KIDs from the Uint8Array fields of a parsed segment', () => {
  const segment = parse(build([psshBox(), sinfBox()]).bytes);
  const p = findBox(segment.boxes, 'pssh') as unknown as ProtectionSystemSpecificHeaderBox;
  const tenc = findBox(segment.boxes, 'tenc') as unknown as TrackEncryptionBox;
  assert.equal(derived('systemId', p.systemId, undefined), `Widevine · ${WIDEVINE}`);
  assert.equal(derived('kid', p.kid, undefined), KID_UUID);
  assert.equal(derived('defaultKid', tenc.defaultKid, undefined), KID_UUID);
});

test('DRM init data: pssh and sinf trees with box sizes', () => {
  const cenc = parseInitData('cenc', build([psshBox()]).bytes);
  assert.match(cenc.title, /1 pssh \(Widevine\)/);
  assert.deepEqual(cenc.nodes[0].children?.find((n) => n.label === 'KID')?.value, KID_UUID);
  const sinf = build([sinfBox()]);
  const s = parseInitData('sinf', sinf.bytes);
  assert.equal(s.nodes[0].label, 'sinf');
  assert.equal(s.nodes[0].value, `${sinf.bytes.length} B`);
  assert.deepEqual(
    s.nodes[0].children?.map((n) => [n.label, n.value]),
    ['frma', 'schm', 'schi'].map((t) => [t, `${sinf.at(`sinf/${t}`).size} B`]),
  );
});
