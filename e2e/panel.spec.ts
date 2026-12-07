import { expect, test, type Page } from '@playwright/test';
import { initSegment, KID_UUID, mediaSegment, u32, WIDEVINE, type Built, type Placed } from '../test/fixtures/segments';
import { capture, openPanel, selectBox } from './panel';

/**
 * The Segments view of the built panel, fed with hand-built segments. The builder knows where it wrote each box,
 * so the expected sizes and offsets are independent of the parser (cml-iso-bmff 2.x boxes carry neither;
 * the panel gets them from `src/extent.ts`).
 */

const INIT = 'https://cdn.example/v/init.mp4';
const MEDIA = 'https://cdn.example/v/seg-1.m4s';
const n = (v: number) => v.toLocaleString('en-US');
const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0'));

async function withSegments(page: Page, segments: [string, Built][]): Promise<void> {
  await openPanel(page);
  for (const [url, s] of segments) await capture(page, url, s);
  await expect(page.locator('#count')).toContainText(`${segments.length} segment`);
}

const index = (built: Built, path: string) => built.layout.findIndex((l) => l.path === path);
const position = (p: Placed) => `${n(p.size)} B @ 0x${p.offset.toString(16)} (${p.offset}) – 0x${(p.offset + p.size - 1).toString(16)}`;

for (const [name, url, built] of [
  ['init', INIT, initSegment()],
  ['media', MEDIA, mediaSegment()],
] as const) {
  test(`tree of the ${name} segment: every box with the size it has in the bytes`, async ({ page }) => {
    await withSegments(page, [[url, built]]);
    await selectBox(page, url.split('/').pop()!, 0);
    const rows = page.locator('#tree .tree-row');
    await expect(rows).toHaveCount(built.layout.length);
    const shown = await rows.evaluateAll((els) => els.map((e) => `${e.querySelector('.tree-type')?.textContent} ${e.querySelector('.tree-size')?.textContent}`));
    expect(shown).toEqual(built.layout.map((l) => `${l.type} ${n(l.size)}`));
  });
}

test('fields pane: position of parsed, container, raw and dref entry boxes', async ({ page }) => {
  const init = initSegment();
  const media = mediaSegment();
  await withSegments(page, [[INIT, init], [MEDIA, media]]);
  for (const [built, name, path] of [
    [media, 'seg-1.m4s', 'moof'],
    [media, 'seg-1.m4s', 'moof/traf/trun'],
    [media, 'seg-1.m4s', 'moof/traf/uuid'],
    [media, 'seg-1.m4s', 'mdat'],
    [init, 'init.mp4', 'moov/trak/mdia/minf/dinf/dref/url '],
  ] as const) {
    await selectBox(page, name, index(built, path));
    await expect(page.locator('#fields .fields-pos'), path).toHaveText(position(built.at(path)));
  }
});

test('hex view: the selected box starts with its size and type, shaded as header', async ({ page }) => {
  const media = mediaSegment();
  await withSegments(page, [[MEDIA, media]]);
  for (const path of ['moof/traf/trun', 'mdat']) {
    const p = media.at(path);
    await selectBox(page, 'seg-1.m4s', index(media, path));
    const header = page.locator('#hex .hex-byte').filter({ has: page.locator('xpath=self::*[@data-rel>=0 and @data-rel<8]') });
    await expect(header).toHaveText(hex([...media.bytes.subarray(p.offset, p.offset + 8)]));
    await expect(header).toHaveClass(Array(8).fill(/hdr/));
  }
});

test('hovering a field highlights the bytes that hold its value', async ({ page }) => {
  const media = mediaSegment();
  const dataOffset = media.at('moof').size + 8;
  await withSegments(page, [[MEDIA, media]]);
  await selectBox(page, 'seg-1.m4s', index(media, 'moof/traf/trun'));
  await page.locator('#fields .fields-key[data-key="dataOffset"]').hover();
  const active = page.locator('#hex .hex-byte.active');
  await expect(active).toHaveText(hex(u32(dataOffset)));
  expect(await active.evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.rel)))).toEqual([16, 17, 18, 19]);
});

for (const largesize of [false, true]) {
  test(`trun sample table: offsets into the mdat payload and frame types (${largesize ? '16' : '8'}-byte mdat header)`, async ({ page }) => {
    const media = mediaSegment({ largesize });
    const mdat = media.at('mdat');
    // the init segment gives the track its codec, which frame types are parsed with
    await withSegments(page, [[INIT, initSegment()], [MEDIA, media]]);
    await selectBox(page, 'seg-1.m4s', index(media, 'moof/traf/trun'));
    const table = page.locator('#fields .sample-table table');
    const headers = await table.locator('th').allTextContents();
    const column = (name: string) => table.locator(`tbody tr td:nth-child(${headers.indexOf(name) + 1})`);
    await expect(column('offset')).toHaveText([n(mdat.offset + mdat.headerSize), n(mdat.offset + mdat.headerSize + 6)]);
    await expect(column('type')).toHaveText(['I', 'P']);
  });
}

test('segment list: mdat and sidx checks warn only for the broken segments', async ({ page }) => {
  await withSegments(page, [
    ['https://cdn.example/v/seg-1.m4s', mediaSegment()],
    ['https://cdn.example/v/seg-2.m4s', mediaSegment({ largesize: true })],
    ['https://cdn.example/v/seg-3.m4s', mediaSegment({ mdatExtra: 3 })],
    ['https://cdn.example/v/seg-4.m4s', mediaSegment({ sidxShort: 5 })],
  ]);
  const row = (name: string) => page.locator('.seg-row', { has: page.locator('.seg-name', { hasText: name }) });
  await expect(row('seg-1.m4s').locator('.seg-error')).toHaveCount(0);
  await expect(row('seg-2.m4s').locator('.seg-error')).toHaveCount(0);
  await expect(row('seg-3.m4s')).toHaveAttribute('title', /mdat 15 B, trun samples sum to 12 B/);
  await expect(row('seg-4.m4s')).toHaveAttribute('title', /first 'sidx' documents/);
});

test('pssh: DRM system name and KID in the fields pane', async ({ page }) => {
  const init = initSegment();
  await withSegments(page, [[INIT, init]]);
  await selectBox(page, 'init.mp4', index(init, 'moov/pssh'));
  await expect(page.locator('#fields .fields-derived', { hasText: 'Widevine' })).toHaveText(`Widevine · ${WIDEVINE}`);
  await expect(page.locator('#fields .fields-note')).toContainText(`KIDs: ${KID_UUID}`);
});

test('a box its reader cannot read stays raw with the error; the rest of the segment is shown', async ({ page }) => {
  const init = initSegment({ brokenAvcC: true });
  await withSegments(page, [[INIT, init]]);
  await selectBox(page, 'init.mp4', index(init, 'moov/trak/mdia/minf/stbl/stsd/avc1/avcC'));
  await expect(page.locator('#fields .fields-note')).toContainText('Not decoded, the reader failed');
  await expect(page.locator('#tree .tree-row')).toHaveCount(init.layout.length);
});
