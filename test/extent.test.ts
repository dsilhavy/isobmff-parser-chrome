import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBytes, readIsoBoxes, readUint8, type IsoBoxReadCursor, type IsoBoxReaderMap, type ParsedIsoBox } from '@svta/cml-iso-bmff';
import { childrenOf, isRawBox } from '../src/boxes';
import { extentOf, trackReaders } from '../src/extent';
import { readBoxes } from '../src/readers';

const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const boxBytes = (type: string, ...parts: number[][]): number[] => {
  const payload = parts.flatMap((p) => [...p]);
  return [...u32(8 + payload.length), ...ascii(type), ...payload];
};

test('extentOf: offset, size and header size of parsed, container and raw boxes', () => {
  const ftyp = boxBytes('ftyp', ascii('iso6'), u32(0));
  const mfhd = boxBytes('mfhd', [0, 0, 0, 0], u32(7));
  const free = boxBytes('zzzz', [1, 2, 3]); // no reader: raw box
  const moof = boxBytes('moof', mfhd, free);
  const boxes = readBoxes(new Uint8Array([...ftyp, ...moof]));
  const [f, m] = boxes;
  const [h, z] = childrenOf(m);
  assert.deepEqual(extentOf(f), { offset: 0, size: 16, headerSize: 8, error: undefined });
  assert.deepEqual(extentOf(m), { offset: 16, size: 8 + 16 + 11, headerSize: 8, error: undefined });
  assert.deepEqual(extentOf(h), { offset: 24, size: 16, headerSize: 8, error: undefined });
  assert.equal(isRawBox(z), true);
  assert.deepEqual(extentOf(z), { offset: 40, size: 11, headerSize: 8 });
});

test('extentOf: offsets are relative to the parsed view, not its ArrayBuffer', () => {
  const buffer = new Uint8Array([0, 0, 0, 0, ...boxBytes('zzzz', [1]), ...boxBytes('mfhd', [0, 0, 0, 0], u32(1))]);
  const [z, h] = readBoxes(buffer.subarray(4));
  assert.equal(extentOf(z).offset, 0);
  assert.equal(extentOf(h).offset, 9);
});

test('extentOf: a largesize header is 16 bytes', () => {
  const body = [0, 0, 0, 0, ...u32(3)];
  const bytes = new Uint8Array([...u32(1), ...ascii('mfhd'), ...u32(0), ...u32(16 + body.length), ...body]);
  const [h] = readBoxes(bytes) as (ParsedIsoBox & { sequenceNumber: number })[];
  assert.equal(h.sequenceNumber, 3);
  assert.deepEqual(extentOf(h), { offset: 0, size: 24, headerSize: 16, error: undefined });
});

test('a reader that fails keeps its box raw with the error; the siblings still parse', () => {
  const broken = boxBytes('avcC', [1, 0x64]); // configuration record cut after two bytes
  const mfhd = boxBytes('mfhd', [0, 0, 0, 0], u32(9));
  const [a, h] = readBoxes(new Uint8Array([...broken, ...mfhd]));
  assert.equal(isRawBox(a), true);
  assert.equal(a.type, 'avcC');
  assert.match(extentOf(a).error ?? '', /./);
  assert.equal((h as unknown as { sequenceNumber: number }).sequenceNumber, 9);
});

test('trackReaders: a uuid reader starts after usertype, so the header has 16 more bytes', () => {
  const usertype = Array.from({ length: 16 }, (_, i) => i);
  const bytes = new Uint8Array(boxBytes('uuid', usertype, [7]));
  const uuid = (c: IsoBoxReadCursor) => ({ type: 'uuid', userType: readBytes(c, 16), value: readUint8(c) });
  const [b] = readIsoBoxes(bytes, { readers: trackReaders({ uuid }) as IsoBoxReaderMap });
  assert.equal((b as unknown as { value: number }).value, 7);
  assert.deepEqual(extentOf(b), { offset: 0, size: 25, headerSize: 24, error: undefined });
});
