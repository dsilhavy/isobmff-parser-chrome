import type { Page } from '@playwright/test';
import type { Built } from '../test/fixtures/segments';

/**
 * Opens the built panel with a stand-in for the DevTools page: a bridge that keeps the panel's sink
 * (`src/bridge.ts` `Sink`), and the one `chrome.devtools` call the panel makes on its own (the EME poll).
 */
export async function openPanel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__isobmffBridge = {
      connect: (sink: unknown) => (w.__sink = sink),
      setVisible: () => {},
    };
    w.chrome = { devtools: { inspectedWindow: { eval: (_: string, cb?: (r: null) => void) => cb?.(null), reload: () => {} } }, runtime: {} };
  });
  await page.goto('/panel.html');
  await page.waitForFunction(() => '__sink' in window);
}

/** Hands a captured segment to the panel, as the network bridge does for a response body. */
export async function capture(page: Page, url: string, segment: Built): Promise<void> {
  await page.evaluate(
    ({ url, bytes }) => {
      const sink = (window as unknown as { __sink: { event(e: unknown): void } }).__sink;
      sink.event({ type: 'segment', segment: { url, time: Date.now(), bytes: new Uint8Array(bytes) } });
    },
    { url, bytes: [...segment.bytes] },
  );
}

/** Selects a captured segment by its file name, then a box by its position in the tree (depth-first index). */
export async function selectBox(page: Page, name: string, index: number): Promise<void> {
  await page.locator('.seg-row', { has: page.locator('.seg-name', { hasText: name }) }).click();
  await page.locator('#tree .tree-row').nth(index).click();
}
