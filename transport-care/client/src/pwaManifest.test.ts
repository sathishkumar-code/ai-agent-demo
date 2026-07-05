import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { pwaManifest } from './pwaManifest';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Read a PNG's intrinsic dimensions straight from its IHDR chunk (width is a
// big-endian uint32 at byte offset 16, height at 20).
function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(join(publicDir, file));
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  expect([...buf.subarray(0, 8)]).toEqual(signature);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('PWA web app manifest', () => {
  it('declares the installability fields', () => {
    expect(pwaManifest.name).toBe('TransportCare');
    expect(pwaManifest.short_name).toBe('TransportCare');
    expect(pwaManifest.display).toBe('standalone');
    expect(pwaManifest.start_url).toBe('/');
    expect(pwaManifest.scope).toBe('/');
    expect(pwaManifest.theme_color).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(pwaManifest.background_color).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('provides 192px and 512px icons plus a maskable variant', () => {
    const icons = pwaManifest.icons ?? [];
    const sizes = icons.map((icon) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect(icons.every((icon) => icon.type === 'image/png')).toBe(true);
    expect(icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
  });

  it('ships icon files matching their declared sizes', () => {
    for (const icon of pwaManifest.icons ?? []) {
      expect(icon.sizes).toBeDefined();
      const [w, h] = (icon.sizes ?? '').split('x').map(Number);
      expect(pngSize(icon.src)).toEqual({ width: w, height: h });
    }
  });
});

describe('offline fallback page', () => {
  const html = readFileSync(join(publicDir, 'offline.html'), 'utf8');

  it('shows a friendly offline message', () => {
    expect(html).toMatch(/You are offline/i);
    expect(html.toLowerCase()).toContain('<title>');
  });

  it('has no external network dependencies (renders while offline)', () => {
    // No remote scripts/styles/images — everything must be inline so the page
    // renders with no connectivity.
    expect(html).not.toMatch(/(src|href)\s*=\s*["']https?:\/\//i);
    expect(html).not.toMatch(/<link[^>]+stylesheet/i);
  });
});
