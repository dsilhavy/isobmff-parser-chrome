import type { IsoRawBox, ParsedIsoBox, TrackRunBox, TrackRunSample } from '@svta/cml-iso-bmff';

/** A box with no reader: its type and its bytes (`readIsoBoxes` result, or a box whose reader failed). */
export const isRawBox = (box: ParsedIsoBox): box is IsoRawBox => 'headerSize' in box && (box as { bytes?: unknown }).bytes instanceof Uint8Array;

/** Samples of a trun: one empty sample per count when the trun has no per-sample fields (all from defaults). */
export const runSamples = (trun: TrackRunBox): TrackRunSample[] => trun.samples ?? Array.from({ length: trun.sampleCount }, () => ({}));

/** Child boxes: `boxes` of containers, of sample entries and of stsd/dref. */
export const childrenOf = (box: ParsedIsoBox): ParsedIsoBox[] => {
  const b = box as { boxes?: ParsedIsoBox[] };
  return b.boxes ?? [];
};

/** Depth-first search for the first box of `type`. */
export function findBox(boxes: ParsedIsoBox[], type: string): ParsedIsoBox | undefined {
  for (const b of boxes) {
    if (b.type === type) return b;
    const hit = findBox(childrenOf(b), type);
    if (hit) return hit;
  }
  return undefined;
}

/** Ancestors of `target`, root first; undefined if not in the tree. */
export function pathTo(boxes: ParsedIsoBox[], target: ParsedIsoBox, trail: ParsedIsoBox[] = []): ParsedIsoBox[] | undefined {
  for (const b of boxes) {
    if (b === target) return trail;
    const hit = pathTo(childrenOf(b), target, [...trail, b]);
    if (hit) return hit;
  }
  return undefined;
}
