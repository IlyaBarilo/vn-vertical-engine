import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { flatColor, panoramaColor, coverColor, portraitColor, markerCenter } from '../../tests/e2e/fixtures/graph-pdf.mjs';

const [view, file] = process.argv.slice(2);
assert.ok(['full', 'resources'].includes(view), 'Неизвестный тип графа');
const { width, height, data } = PNG.sync.read(await readFile(file));

// При растеризации PDF края сглаживаются, а цвета переводятся в sRGB.
function matches(index, color) {
  const offset = index * 4;
  return Math.abs(data[offset] - color[0]) <= 20 &&
    Math.abs(data[offset + 1] - color[1]) <= 20 &&
    Math.abs(data[offset + 2] - color[2]) <= 20;
}

// Находим отдельные одноцветные области, не привязываясь к формату бумаги и полям Safari.
function findFrames(color) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    if (matches(i, color)) mask[i] = 1;
  }
  const frames = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    const queue = [start];
    mask[start] = 0;
    let left = width, right = 0, top = height, bottom = 0;
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      const x = current % width;
      const y = Math.floor(current / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (const neighbor of [current - width, current + width, x > 0 ? current - 1 : -1, x < width - 1 ? current + 1 : -1]) {
        if (!mask[neighbor]) continue;
        mask[neighbor] = 0;
        queue.push(neighbor);
      }
    }
    // Отсекаем мелкие фрагменты значков и текста, не похожие на заливку миниатюры.
    if (right - left >= 18 && bottom - top >= 18 && queue.length > (right - left) * (bottom - top) / 2) {
      frames.push({ left, right, top, bottom });
    }
  }
  return frames;
}

const backgrounds = view === 'full' ? 2 : 1;
const resources = [];
for (const [label, color, count] of [
  ['Фон', flatColor, backgrounds], ['Панорама', panoramaColor, backgrounds],
  ['Портрет', portraitColor, 1], ['Обложка', coverColor, 1]
]) {
  const frames = findFrames(color);
  console.log(view, label, frames);
  assert.equal(frames.length, count, label + ' — число миниатюр в PDF');
  // В контрольной новелле узлы ресурсов слева, а вторая копия фона принадлежит сцене справа.
  const resource = frames.length === 2 && frames[1].left < frames[0].left ? frames[1] : frames[0];
  resources.push(resource);
  if (frames.length === 2) {
    assert.ok(Math.max(frames[0].left, frames[1].left) > resource.right, label + ' — фон сцены сместился к ресурсам');
  }
  for (const { left, right, top, bottom } of frames) {
    // Если Safari оставил только верх картинки, центральная метка исчезнет из рамки.
    for (const [x, y] of [[0.5, 0.5], [0.26, 0.26], [0.74, 0.26], [0.26, 0.68], [0.74, 0.68]]) {
      const index = Math.round(top + (bottom - top) * y) * width + Math.round(left + (right - left) * x);
      assert.ok(matches(index, x === 0.5 ? markerCenter : color), `${label} — смещение или обрезка в PDF (${x}, ${y})`);
    }
  }
}

// Сдвиг целой картинки сохраняет её внутреннюю метку, но нарушает выравнивание столбца ресурсов.
const reference = resources[0];
for (const frame of resources.slice(1)) {
  const dx = (frame.left + frame.right - reference.left - reference.right) / 2;
  assert.ok(Math.abs(dx) < (reference.right - reference.left) * 0.2, 'Смещение миниатюры в столбце ресурсов');
}
