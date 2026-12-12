import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'playwright-core/lib/utilsBundle';

const panoramaData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Размеры пакета совпадают с тестовым изображением, включая крупную панораму для печати.
export function createPanoramaCss(quality, dataUrl = panoramaData, width = 1, height = 1) {
  return [
    '#vn360-pack {',
    '  --vn360-schema: "vn360-css-pack-v1";',
    `  --vn360-mode: "${quality}";`,
    '  --vn360-mime: "image/png";',
    `  --vn360-width: "${width}";`,
    `  --vn360-height: "${height}";`,
    `  --vn360-size: "${Buffer.from(dataUrl.split(',')[1], 'base64').length}";`,
    '  --vn360-quality: "1";',
    '  --vn360-chunk-count: "1";',
    `  --vn360-data-0: "${dataUrl}";`,
    '}',
    ''
  ].join('\n');
}

export const markerCenter = [40, 100, 220, 255];
export const flatColor = [6, 165, 117, 255];
export const panoramaColor = [32, 195, 220, 255];
export const portraitColor = [141, 63, 224, 255];
export const coverColor = [242, 112, 29, 255];

// Синяя метка отличает центр изображения от однотонного края, видимого при обрезке в WebKit.
function createGraphMarkerPng(width, height, color) {
  const image = new PNG({ width, height });
  image.data.fill(Buffer.from(color));
  const radius = Math.floor(Math.min(width, height) / 8);
  const center = Buffer.from(markerCenter);
  for (let y = height / 2 - radius; y < height / 2 + radius; y++) {
    const offset = (y * width + width / 2) * 4;
    image.data.fill(center, offset - radius * 4, offset + radius * 4);
  }
  return PNG.sync.write(image);
}

// Safari и Playwright открывают один и тот же локальный проект с различимыми цветами миниатюр.
export async function writeGraphPdfFixture(fixtureRoot) {
  await mkdir(path.join(fixtureRoot, 'assets/360'), { recursive: true });
  const story = [
    '[meta]', 'lang = ru', 'startScene = intro', 'mode = debug', 'autosave = false', 'transition = none',
    '[bg]', 'flat file=assets/print-flat.png', 'pano file=assets/360/print-360.css 360 quality=normal',
    '[char]', 'anna emotion=neutral file=assets/print-portrait.png name="Анна"',
    '[game]', 'demo file=assets/games/demo.html cover=assets/games/demo.jpg title="Игра"',
    '[scene]', 'scene intro', '"Открытие графа"', 'goto first',
    'scene first', 'bg flat', 'show anna neutral', '"Портрет"', 'goto second',
    'scene second', 'bg pano', '"Панорама"'
  ].join('\n');
  await writeFile(path.join(fixtureRoot, 'story.js'), `window.STORY_TEXT = ${JSON.stringify(story)};\r\n`);
  await writeFile(path.join(fixtureRoot, 'assets/print-flat.png'), createGraphMarkerPng(320, 512, flatColor));
  await writeFile(path.join(fixtureRoot, 'assets/print-portrait.png'), createGraphMarkerPng(256, 384, portraitColor));
  // Крупная панорама проверяет и исходный img на экране, и уменьшенную PNG-копию для печати.
  const pano = createGraphMarkerPng(1024, 512, panoramaColor);
  const pack = createPanoramaCss('normal', 'data:image/png;base64,' + pano.toString('base64'), 1024, 512);
  await writeFile(path.join(fixtureRoot, 'assets/360/print-360.css'), pack.replace(/\n/g, '\r\n'));
  // WebP без потерь, 32×48, с синей меткой 8×8 на оранжевом фоне. В сценарии остался путь к JPG.
  await mkdir(path.join(fixtureRoot, 'assets/games'), { recursive: true });
  const cover = 'UklGRjwAAABXRUJQVlA4TDAAAAAvH8ALAA9wBrKjKD+Ie/6jBYoZSYIQxt9yDOq9B0BE/+cBAAAAAAAAAAAAQDrzrwk=';
  await writeFile(path.join(fixtureRoot, 'assets/games/demo.webp'), Buffer.from(cover, 'base64'));
}
