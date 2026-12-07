import {
  CONTAINERS,
  createDefaultReaderConfig,
  readBytes,
  readChildBoxes,
  readFourCc,
  readInt16,
  readIsoBoxes,
  readUint16,
  readUint24,
  readUint32,
  readUint8,
  readWideUint,
  type IsoBoxReadConfig,
  type IsoBoxReadCursor,
  type IsoBoxReaderMap,
  type ParsedIsoBox,
} from '@svta/cml-iso-bmff';
import { childrenOf } from './boxes';
import { fullBox, left, rest } from './cursor';
import { trackRawBoxes, trackReaders } from './extent';
import { mediaEntryReaders, mediaReaders } from './readers-media';
import { readSbgp, readSgpd } from './sample-groups';

type Cursor = IsoBoxReadCursor;
const fourcc = readFourCc;

/** Sample Encryption Box (ISO/IEC 23001-7 7.2): types of the library 1.x, which 2.x no longer exports. */
interface SampleEncryptionBox {
  samples: { initializationVector?: Uint8Array; subsampleEncryption?: { bytesOfClearData: number; bytesOfProtectedData: number }[] }[];
}

/** Sample Encryption Box (ISO/IEC 23001-7 7.2). IV size is not in the box; the first of 8/16/0 that consumes it exactly wins. */
// ponytail: IV size guessed by exact fit; wire tenc.defaultPerSampleIvSize through if a stream defeats the heuristic
function readSenc(c: Cursor) {
  const { version, flags } = fullBox(c);
  const sampleCount = readUint32(c);
  const data = rest(c);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const attempt = (ivSize: number) => {
    let pos = 0;
    const samples: SampleEncryptionBox['samples'] = [];
    for (let i = 0; i < sampleCount; i++) {
      if (pos + ivSize > data.byteLength) return null;
      const sample: SampleEncryptionBox['samples'][number] = { initializationVector: data.slice(pos, pos + ivSize) };
      pos += ivSize;
      if (flags & 2) {
        if (pos + 2 > data.byteLength) return null;
        const n = dv.getUint16(pos);
        pos += 2;
        if (pos + n * 6 > data.byteLength) return null;
        sample.subsampleEncryption = [];
        for (let k = 0; k < n; k++, pos += 6) {
          sample.subsampleEncryption.push({ bytesOfClearData: dv.getUint16(pos), bytesOfProtectedData: dv.getUint32(pos + 2) });
        }
      }
      samples.push(sample);
    }
    return pos === data.byteLength ? samples : null;
  };
  for (const ivSize of [8, 16, 0]) {
    const samples = attempt(ivSize);
    if (samples) return { version, flags, sampleCount, ivSize, samples };
  }
  return { version, flags, sampleCount, ivSize: NaN, samples: [] };
}

function readSaiz(c: Cursor) {
  const { version, flags } = fullBox(c);
  const aux = flags & 1 ? { auxInfoType: fourcc(c), auxInfoTypeParameter: readUint32(c) } : {};
  const defaultSampleInfoSize = readUint8(c);
  const sampleCount = readUint32(c);
  const sizes = defaultSampleInfoSize === 0 ? { sampleInfoSize: [...readBytes(c, sampleCount)] } : {};
  return { version, flags, ...aux, defaultSampleInfoSize, sampleCount, ...sizes };
}

function readSaio(c: Cursor) {
  const { version, flags } = fullBox(c);
  const aux = flags & 1 ? { auxInfoType: fourcc(c), auxInfoTypeParameter: readUint32(c) } : {};
  const entryCount = readUint32(c);
  const offset: number[] = [];
  for (let i = 0; i < entryCount; i++) offset.push(readWideUint(c, version === 1 ? 8 : 4));
  return { version, flags, ...aux, entryCount, offset };
}

// ---------- codec configuration records ----------

const nalus = (c: Cursor, count: number): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) out.push(readBytes(c, readUint16(c)));
  return out;
};

/** ISO/IEC 14496-15 5.3.3.1 AVCDecoderConfigurationRecord */
function readAvcC(c: Cursor) {
  const configurationVersion = readUint8(c);
  const avcProfileIndication = readUint8(c);
  const profileCompatibility = readUint8(c);
  const avcLevelIndication = readUint8(c);
  const lengthSizeMinusOne = readUint8(c) & 3;
  const sps = nalus(c, readUint8(c) & 31);
  const pps = nalus(c, readUint8(c));
  const ext =
    [100, 110, 122, 144].includes(avcProfileIndication) && left(c) >= 4
      ? { chromaFormat: readUint8(c) & 3, bitDepthLuma: (readUint8(c) & 7) + 8, bitDepthChroma: (readUint8(c) & 7) + 8 }
      : {};
  return { configurationVersion, avcProfileIndication, profileCompatibility, avcLevelIndication, lengthSizeMinusOne, sps, pps, ...ext };
}

/** ISO/IEC 14496-15 8.3.3.1 HEVCDecoderConfigurationRecord */
function readHvcC(c: Cursor) {
  const configurationVersion = readUint8(c);
  const b1 = readUint8(c);
  const generalProfileCompatibilityFlags = readUint32(c);
  const generalConstraintIndicatorFlags = readBytes(c, 6);
  const generalLevelIdc = readUint8(c);
  const minSpatialSegmentationIdc = readUint16(c) & 0x0fff;
  const parallelismType = readUint8(c) & 3;
  const chromaFormatIdc = readUint8(c) & 3;
  const bitDepthLumaMinus8 = readUint8(c) & 7;
  const bitDepthChromaMinus8 = readUint8(c) & 7;
  const avgFrameRate = readUint16(c);
  const b21 = readUint8(c);
  const numOfArrays = readUint8(c);
  const arrays: { nalUnitType: number; nalus: Uint8Array[] }[] = [];
  for (let i = 0; i < numOfArrays; i++) {
    const nalUnitType = readUint8(c) & 63;
    arrays.push({ nalUnitType, nalus: nalus(c, readUint16(c)) });
  }
  return {
    configurationVersion,
    generalProfileSpace: b1 >> 6,
    generalTierFlag: (b1 >> 5) & 1,
    generalProfileIdc: b1 & 31,
    generalProfileCompatibilityFlags,
    generalConstraintIndicatorFlags,
    generalLevelIdc,
    minSpatialSegmentationIdc,
    parallelismType,
    chromaFormatIdc,
    bitDepthLumaMinus8,
    bitDepthChromaMinus8,
    avgFrameRate,
    constantFrameRate: b21 >> 6,
    numTemporalLayers: (b21 >> 3) & 7,
    temporalIdNested: (b21 >> 2) & 1,
    lengthSizeMinusOne: b21 & 3,
    arrays,
  };
}

/** AV1 ISOBMFF binding 2.3 AV1CodecConfigurationRecord */
function readAv1C(c: Cursor) {
  const b0 = readUint8(c);
  const b1 = readUint8(c);
  const b2 = readUint8(c);
  const b3 = readUint8(c);
  return {
    marker: b0 >> 7,
    version: b0 & 127,
    seqProfile: b1 >> 5,
    seqLevelIdx0: b1 & 31,
    seqTier0: b2 >> 7,
    highBitdepth: (b2 >> 6) & 1,
    twelveBit: (b2 >> 5) & 1,
    monochrome: (b2 >> 4) & 1,
    chromaSubsamplingX: (b2 >> 3) & 1,
    chromaSubsamplingY: (b2 >> 2) & 1,
    chromaSamplePosition: b2 & 3,
    initialPresentationDelayPresent: (b3 >> 4) & 1,
    initialPresentationDelayMinusOne: b3 & 15,
    configOBUs: rest(c),
  };
}

/** VP Codec ISO Media File Format Binding: VPCodecConfigurationRecord */
function readVpcC(c: Cursor) {
  const { version, flags } = fullBox(c);
  const profile = readUint8(c);
  const level = readUint8(c);
  const b = readUint8(c);
  return {
    version,
    flags,
    profile,
    level,
    bitDepth: b >> 4,
    chromaSubsampling: (b >> 1) & 7,
    videoFullRangeFlag: b & 1,
    colourPrimaries: readUint8(c),
    transferCharacteristics: readUint8(c),
    matrixCoefficients: readUint8(c),
    codecInitializationData: readBytes(c, readUint16(c)),
  };
}

/** ISO/IEC 14496-1 ES_Descriptor with DecoderConfigDescriptor and AudioSpecificConfig (14496-3 1.6.2.1). */
function readEsds(c: Cursor) {
  const { version, flags } = fullBox(c);
  const out: Record<string, number> = { version, flags };
  const size = () => {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const b = readUint8(c);
      n = (n << 7) | (b & 127);
      if (!(b & 128)) break;
    }
    return n;
  };
  while (left(c) >= 2) {
    const tag = readUint8(c);
    const len = size();
    const end = c.pos + len;
    if (tag === 0x03) {
      out.esId = readUint16(c);
      const f = readUint8(c);
      if (f & 0x80) c.pos += 2; // dependsOn_ES_ID
      if (f & 0x40) c.pos += readUint8(c); // URL
      if (f & 0x20) c.pos += 2; // OCR_ES_Id
      continue; // children follow inline
    }
    if (tag === 0x04) {
      out.objectTypeIndication = readUint8(c);
      out.streamType = readUint8(c) >> 2;
      out.bufferSizeDB = readUint24(c);
      out.maxBitrate = readUint32(c);
      out.avgBitrate = readUint32(c);
      continue;
    }
    if (tag === 0x05 && len >= 2) {
      const b0 = readUint8(c);
      const b1 = readUint8(c);
      let aot = b0 >> 3;
      let sfi = ((b0 & 7) << 1) | (b1 >> 7);
      let chan = (b1 >> 3) & 15;
      if (aot === 31 && len >= 3) {
        const b2 = readUint8(c);
        aot = 32 + (((b0 & 7) << 3) | (b1 >> 5));
        sfi = (b1 >> 1) & 15;
        chan = ((b1 & 1) << 3) | (b2 >> 5);
      }
      out.audioObjectType = aot;
      out.samplingFrequencyIndex = sfi;
      out.channelConfiguration = chan;
    }
    c.pos += Math.max(0, Math.min(end, c.end) - c.pos); // rest of this descriptor (or an unknown one)
  }
  return out;
}

/** Opus in ISOBMFF: OpusSpecificBox */
function readDOps(c: Cursor) {
  return {
    version: readUint8(c),
    outputChannelCount: readUint8(c),
    preSkip: readUint16(c),
    inputSampleRate: readUint32(c),
    outputGain: readInt16(c),
    channelMappingFamily: readUint8(c),
  };
}

/** A reader here returns the fields of its box; the library wants the box with its `type`. */
const typed =
  (read: (c: Cursor) => object) =>
  (c: Cursor, type: string) => ({ type, ...read(c) });

/** The library reads a container with no reader itself; a reader here lets `trackReaders` record its extent. */
const readContainer = (c: Cursor, type: string) => ({ type, boxes: readChildBoxes(c) });

const custom: Record<string, (c: Cursor) => object> = {
  ...mediaReaders,
  sgpd: readSgpd,
  sbgp: readSbgp,
  senc: readSenc,
  saiz: readSaiz,
  saio: readSaio,
  avcC: readAvcC,
  hvcC: readHvcC,
  av1C: readAv1C,
  vpcC: readVpcC,
  esds: readEsds,
  dOps: readDOps,
};

/**
 * Library defaults plus readers it lacks: more sample entries and their extension boxes, CENC sample boxes,
 * codec configuration records. Each reader records the extent of its box (`src/extent.ts`).
 */
// ponytail: the custom box types are not declared in IsoCustomBoxMap, so the map is cast; declare them to type `isIsoBoxType` narrowing
export const readerConfig: IsoBoxReadConfig = {
  readers: trackReaders({
    ...Object.fromEntries(CONTAINERS.map((t) => [t, readContainer])),
    ...(createDefaultReaderConfig().readers as Record<string, (c: Cursor, type: string) => { type: string }>),
    ...mediaEntryReaders,
    ...Object.fromEntries(Object.entries(custom).map(([t, read]) => [t, typed(read)])),
  }) as IsoBoxReaderMap,
};

/** Parses the boxes of `bytes` with `readerConfig`; `extentOf` then knows where each box is. */
export function readBoxes(bytes: Uint8Array): ParsedIsoBox[] {
  const boxes = readIsoBoxes(bytes, readerConfig);
  trackRawBoxes(boxes, bytes, childrenOf);
  return boxes;
}
