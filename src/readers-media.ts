import {
  readAudioSampleEntry,
  readBytes,
  readChildBoxes,
  readFourCc,
  readTerminatedUtf8,
  readUint16,
  readUint24,
  readUint32,
  readUint8,
  readVisualSampleEntry,
  readWideUint,
  type IsoBoxReadCursor,
} from '@svta/cml-iso-bmff';
import { fullBox, left, rest } from './cursor';

type Cursor = IsoBoxReadCursor;

/**
 * Sample entries the library has no reader for (so their child boxes would stay opaque),
 * the generic sample entry extensions of ISO/IEC 14496-12 12.1/12.2, and the codec
 * configuration boxes of Dolby, FLAC, Dolby Vision, VVC and MPEG-H audio.
 */

/** MSB-first bit reader over a byte array. */
export class Bits {
  private pos = 0;
  private readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }
  get left(): number {
    return this.data.length * 8 - this.pos;
  }
  u(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++, this.pos++) {
      if (this.pos >= this.data.length * 8) throw new RangeError('read past end');
      v = v * 2 + ((this.data[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
    }
    return v;
  }
  skip(n: number): void {
    this.pos += n;
  }
  align(): void {
    this.pos = (this.pos + 7) & ~7;
  }
}

const bitsOf = (c: Cursor) => new Bits(rest(c));
/** NUL-terminated UTF-8 string, or the rest of the box when the terminator is missing. */
const cstr = readTerminatedUtf8;

// ---------- sample entries (ISO/IEC 14496-12 8.5.2, 12.x) ----------

const sampleEntryHeader = (c: Cursor) => {
  c.pos += 6; // reserved
  return { dataReferenceIndex: readUint16(c) };
};

/** XMLSubtitleSampleEntry ('stpp', 12.6.3): namespaces, schema locations, auxiliary MIME types, then boxes. */
function readStpp(c: Cursor) {
  return { ...sampleEntryHeader(c), namespace: cstr(c), schemaLocation: cstr(c), auxiliaryMimeTypes: cstr(c), boxes: readChildBoxes(c) };
}

/** PlainTextSampleEntry ('wvtt', ISO/IEC 14496-30): only boxes (vttC, vlab, btrt) after the header. */
function readBoxesAfterHeader(c: Cursor) {
  return { ...sampleEntryHeader(c), boxes: readChildBoxes(c) };
}

const AUDIO_ENTRIES = ['ac-3', 'ec-3', 'ac-4', 'Opus', 'fLaC', 'mha1', 'mha2', 'mhm1', 'mhm2', 'dtsc', 'dtse', 'dtsh', 'dtsl', 'dtsx', 'ipcm', 'fpcm', 'alac'];
const VISUAL_ENTRIES = ['vp08', 'vp09', 'av01', 'dvh1', 'dvhe', 'dvav', 'dva1', 'dav1', 'vvc1', 'vvi1', 'avs3', 'mp4v'];

// ---------- 12.1 visual sample entry extensions ----------

/** BitRateBox 'btrt' (8.5.2.2) */
function readBtrt(c: Cursor) {
  return { bufferSizeDB: readUint32(c), maxBitrate: readUint32(c), avgBitrate: readUint32(c) };
}

/** PixelAspectRatioBox 'pasp' (12.1.4) */
function readPasp(c: Cursor) {
  return { hSpacing: readUint32(c), vSpacing: readUint32(c) };
}

/** CleanApertureBox 'clap' (12.1.4) */
function readClap(c: Cursor) {
  const r = () => readUint32(c);
  return {
    cleanApertureWidthN: r(), cleanApertureWidthD: r(), cleanApertureHeightN: r(), cleanApertureHeightD: r(),
    horizOffN: r(), horizOffD: r(), vertOffN: r(), vertOffD: r(),
  };
}

/** ColourInformationBox 'colr' (12.1.5): nclx code points (ITU-T H.273) or an ICC profile. */
function readColr(c: Cursor) {
  const colourType = readFourCc(c);
  if (colourType === 'nclx' || colourType === 'nclc') {
    const out = { colourType, colourPrimaries: readUint16(c), transferCharacteristics: readUint16(c), matrixCoefficients: readUint16(c) };
    return colourType === 'nclx' && left(c) ? { ...out, fullRangeFlag: readUint8(c) >> 7 } : out;
  }
  return { colourType, iccProfile: rest(c) };
}

/** ContentLightLevelBox 'clli' (12.1.6), cd/m² */
function readClli(c: Cursor) {
  return { maxContentLightLevel: readUint16(c), maxPicAverageLightLevel: readUint16(c) };
}

/** MasteringDisplayColourVolumeBox 'mdcv' (12.1.7): chromaticities in 0.00002 units, luminance in 0.0001 cd/m². */
function readMdcv(c: Cursor) {
  const displayPrimaries: { x: number; y: number }[] = [];
  for (let i = 0; i < 3; i++) displayPrimaries.push({ x: readUint16(c), y: readUint16(c) });
  return {
    displayPrimaries,
    whitePointX: readUint16(c),
    whitePointY: readUint16(c),
    maxDisplayMasteringLuminance: readUint32(c),
    minDisplayMasteringLuminance: readUint32(c),
  };
}

// ---------- 12.2 audio sample entry extensions ----------

/** ChannelLayout 'chnl' (12.2.4). v0 explicit positions need the entry's channel count, so they stay raw. */
function readChnl(c: Cursor) {
  const { version, flags } = fullBox(c);
  const out: Record<string, unknown> = { version, flags };
  const CHANNELS = 1;
  const OBJECTS = 2;
  if (version === 0) {
    const streamStructure = (out.streamStructure = readUint8(c));
    if (streamStructure & CHANNELS) {
      const definedLayout = (out.definedLayout = readUint8(c));
      if (definedLayout === 0) out.speakerPositions = rest(c);
      else out.omittedChannelsMap = readWideUint(c, 8);
    }
    if (streamStructure & OBJECTS && left(c)) out.objectCount = readUint8(c);
    return out;
  }
  const b = readUint8(c);
  const streamStructure = (out.streamStructure = b >> 4);
  out.formatOrdering = b & 15;
  out.baseChannelCount = readUint8(c);
  if (streamStructure & CHANNELS) {
    const definedLayout = (out.definedLayout = readUint8(c));
    if (definedLayout === 0) {
      out.layoutChannelCount = readUint8(c);
      out.speakerPositions = rest(c);
    } else {
      const order = readUint8(c);
      out.channelOrderDefinition = (order >> 1) & 7;
      if (order & 1) out.omittedChannelsMap = readWideUint(c, 8);
    }
  }
  return out;
}

// ---------- codec configuration boxes ----------

/** AC3SpecificBox 'dac3' (ETSI TS 102 366 F.4) */
function readDac3(c: Cursor) {
  const b = bitsOf(c);
  return { fscod: b.u(2), bsid: b.u(5), bsmod: b.u(3), acmod: b.u(3), lfeon: b.u(1), bitRateCode: b.u(5) };
}

/** EC3SpecificBox 'dec3' (ETSI TS 102 366 F.6), with the Dolby Atmos (JOC) extension when present. */
function readDec3(c: Cursor) {
  const b = bitsOf(c);
  const dataRate = b.u(13);
  const numIndSub = b.u(3) + 1;
  const substreams: Record<string, number>[] = [];
  for (let i = 0; i < numIndSub; i++) {
    const s: Record<string, number> = { fscod: b.u(2), bsid: b.u(5) };
    b.skip(1);
    s.asvc = b.u(1);
    s.bsmod = b.u(3);
    s.acmod = b.u(3);
    s.lfeon = b.u(1);
    b.skip(3);
    s.numDepSub = b.u(4);
    if (s.numDepSub > 0) s.chanLoc = b.u(9);
    else b.skip(1);
    substreams.push(s);
  }
  const out: Record<string, unknown> = { dataRate, numIndSub, substreams };
  if (b.left >= 16) {
    b.skip(7);
    out.flagEc3ExtensionTypeA = b.u(1);
    out.complexityIndexTypeA = b.u(8);
  }
  return out;
}

/**
 * AC4SpecificBox 'dac4' (ETSI TS 103 190-2 E.6): the DSI header and, of the first presentation,
 * the version and `mdcompat` that the codec string needs.
 */
// ponytail: stops after the first presentation's mdcompat; the rest of ac4_presentation_v1_dsi is not walked
function readDac4(c: Cursor) {
  const b = bitsOf(c);
  const out: Record<string, unknown> = {
    ac4DsiVersion: b.u(3),
    bitstreamVersion: b.u(7),
    fsIndex: b.u(1),
    frameRateIndex: b.u(4),
    nPresentations: b.u(9),
  };
  try {
    if ((out.bitstreamVersion as number) > 1 && b.u(1)) {
      out.shortProgramId = b.u(16);
      if (b.u(1)) b.skip(128);
    }
    out.bitRateMode = b.u(2);
    out.bitRate = b.u(32);
    out.bitRatePrecision = b.u(32);
    b.align();
    if ((out.nPresentations as number) > 0) {
      out.presentationVersion = b.u(8);
      let presBytes = b.u(8);
      if (presBytes === 255) presBytes += b.u(16);
      const config = b.u(5);
      out.presentationConfig = config;
      if (config !== 0x06) out.mdcompat = b.u(3);
    }
  } catch {
    /* truncated DSI: keep what was read */
  }
  return out;
}

/** FLACSpecificBox 'dfLa' (FLAC in ISOBMFF): metadata blocks, STREAMINFO decoded. */
function readDfLa(c: Cursor) {
  const { version, flags } = fullBox(c);
  const out: Record<string, unknown> = { version, flags };
  const blocks: { type: number; length: number }[] = [];
  while (left(c) >= 4) {
    const h = readUint8(c);
    const length = readUint24(c);
    const type = h & 127;
    blocks.push({ type, length });
    const data = readBytes(c, Math.min(length, left(c)));
    if (type === 0 && data.length >= 18) {
      const b = new Bits(data);
      out.minBlockSize = b.u(16);
      out.maxBlockSize = b.u(16);
      out.minFrameSize = b.u(24);
      out.maxFrameSize = b.u(24);
      out.sampleRate = b.u(20);
      out.channels = b.u(3) + 1;
      out.bitsPerSample = b.u(5) + 1;
      out.totalSamples = b.u(36);
    }
    if (h & 128) break;
  }
  out.metadataBlocks = blocks;
  return out;
}

/** DOVIDecoderConfigurationRecord 'dvcC' / 'dvvC' / 'dvwC' (Dolby Vision streams within ISOBMFF). */
function readDvcC(c: Cursor) {
  const b = bitsOf(c);
  return {
    dvVersionMajor: b.u(8),
    dvVersionMinor: b.u(8),
    dvProfile: b.u(7),
    dvLevel: b.u(6),
    rpuPresentFlag: b.u(1),
    elPresentFlag: b.u(1),
    blPresentFlag: b.u(1),
    dvBlSignalCompatibilityId: b.u(4),
  };
}

/** VvcConfigurationBox 'vvcC' (ISO/IEC 14496-15 11.2.4.2): header and VvcPTLRecord; NAL arrays stay raw. */
function readVvcC(c: Cursor) {
  const { version, flags } = fullBox(c);
  const b = bitsOf(c);
  b.skip(5);
  const out: Record<string, unknown> = { version, flags, lengthSizeMinusOne: b.u(2) };
  const ptlPresent = b.u(1);
  out.ptlPresentFlag = ptlPresent;
  if (!ptlPresent) return out;
  out.olsIdx = b.u(9);
  out.numSublayers = b.u(3);
  out.constantFrameRate = b.u(2);
  out.chromaFormatIdc = b.u(2);
  out.bitDepthMinus8 = b.u(3);
  b.skip(5);
  b.skip(2);
  const numBytesConstraintInfo = b.u(6);
  out.generalProfileIdc = b.u(7);
  out.generalTierFlag = b.u(1);
  out.generalLevelIdc = b.u(8);
  out.ptlFrameOnlyConstraintFlag = b.u(1);
  out.ptlMultilayerEnabledFlag = b.u(1);
  const gci: number[] = [];
  let bitsLeft = numBytesConstraintInfo * 8 - 2;
  while (bitsLeft > 0) {
    const n = Math.min(8, bitsLeft);
    gci.push(b.u(n) << (8 - n));
    bitsLeft -= n;
  }
  out.generalConstraintInfo = new Uint8Array(gci);
  return out;
}

/** MHAConfigurationBox 'mhaC' (ISO/IEC 23008-3 20.5) */
function readMhaC(c: Cursor) {
  const configurationVersion = readUint8(c);
  const mpegh3daProfileLevelIndication = readUint8(c);
  const referenceChannelLayout = readUint8(c);
  const len = left(c) >= 2 ? readUint16(c) : 0;
  return { configurationVersion, mpegh3daProfileLevelIndication, referenceChannelLayout, mpegh3daConfig: readBytes(c, Math.min(len, left(c))) };
}

// ---------- sample tables (8.6–8.7): only counts matter for fragmented streams, entries kept for small tables ----------

const MAX_ENTRIES = 1000;

/** SampleToChunkBox 'stsc' (8.7.4) */
function readStsc(c: Cursor) {
  const { version, flags } = fullBox(c);
  const entryCount = readUint32(c);
  const entries: { firstChunk: number; samplesPerChunk: number; sampleDescriptionIndex: number }[] = [];
  for (let i = 0; i < Math.min(entryCount, MAX_ENTRIES) && left(c) >= 12; i++) {
    entries.push({ firstChunk: readUint32(c), samplesPerChunk: readUint32(c), sampleDescriptionIndex: readUint32(c) });
  }
  return { version, flags, entryCount, entries };
}

/** ChunkOffsetBox 'stco' / 'co64' (8.7.5) */
const chunkOffsets = (size: number) => (c: Cursor) => {
  const { version, flags } = fullBox(c);
  const entryCount = readUint32(c);
  const chunkOffset: number[] = [];
  for (let i = 0; i < Math.min(entryCount, MAX_ENTRIES) && left(c) >= size; i++) chunkOffset.push(readWideUint(c, size as 4 | 8));
  return { version, flags, entryCount, chunkOffset };
};

/** SampleSizeBox 'stsz' (8.7.3.2) */
function readStsz(c: Cursor) {
  const { version, flags } = fullBox(c);
  const sampleSize = readUint32(c);
  const sampleCount = readUint32(c);
  const entrySize: number[] = [];
  if (sampleSize === 0) for (let i = 0; i < Math.min(sampleCount, MAX_ENTRIES) && left(c) >= 4; i++) entrySize.push(readUint32(c));
  return { version, flags, sampleSize, sampleCount, ...(sampleSize === 0 ? { entrySize } : {}) };
}

/** CompactSampleSizeBox 'stz2' (8.7.3.3); sizes stay packed. */
function readStz2(c: Cursor) {
  const { version, flags } = fullBox(c);
  c.pos += 3;
  return { version, flags, fieldSize: readUint8(c), sampleCount: readUint32(c), entrySizes: rest(c) };
}

/** Sample entry readers, by type (the library's own readers, under the types its default config lacks). */
export const mediaEntryReaders = {
  ...Object.fromEntries(AUDIO_ENTRIES.map((t) => [t, readAudioSampleEntry])),
  ...Object.fromEntries(VISUAL_ENTRIES.map((t) => [t, readVisualSampleEntry])),
} as Record<string, (c: Cursor, type: string) => { type: string }>;

/** Readers of the other boxes here; each returns the fields of its box, without `type`. */
export const mediaReaders: Record<string, (c: Cursor) => object> = {
  stpp: readStpp,
  wvtt: readBoxesAfterHeader,
  btrt: readBtrt,
  pasp: readPasp,
  clap: readClap,
  colr: readColr,
  clli: readClli,
  mdcv: readMdcv,
  chnl: readChnl,
  dac3: readDac3,
  dec3: readDec3,
  dac4: readDac4,
  dfLa: readDfLa,
  dvcC: readDvcC,
  dvvC: readDvcC,
  dvwC: readDvcC,
  vvcC: readVvcC,
  mhaC: readMhaC,
  stsc: readStsc,
  stco: chunkOffsets(4),
  co64: chunkOffsets(8),
  stsz: readStsz,
  stz2: readStz2,
};
