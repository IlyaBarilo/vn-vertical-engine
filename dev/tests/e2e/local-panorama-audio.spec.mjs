import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPanoramaCss, writeGraphPdfFixture, markerCenter, flatColor, panoramaColor, portraitColor, coverColor } from './fixtures/graph-pdf.mjs';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureParent = path.join(repositoryRoot, 'dev/.playwright/local-media');
const greenPixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+O8EAAJEAULD4Cs8AAAAAElFTkSuQmCC';
let fixtureRoot;
let server;
let httpOrigin;

// Строгая политика нужна и установленному moz-firefox: настройки автоматизации иначе скрывают отказ текстового file:// пути.
test.use({
  launchOptions: {
    firefoxUserPrefs: {
      'security.fileuri.strict_origin_policy': true,
      ...(process.env.VN_E2E_FIREFOX_SOFTWARE_WEBGL === '1' ? { 'webgl.forbid-software': false } : {})
    }
  }
});

// Записывает синтетические файлы с обязательными для проекта окончаниями CRLF.
async function writeFixture(relativePath, source) {
  await writeFile(path.join(fixtureRoot, relativePath), source.replace(/\r?\n/g, '\r\n'), 'utf8');
}

// Использует настоящий сценарный поток для перехода между двумя CSS-панорамами и перезапуска.
function createStory(quality, first = 'first') {
  const story = [
    '[meta]',
    'title = Local media regression',
    'lang = ru',
    'startScene = intro',
    'mode = release',
    'autosave = false',
    'transition = none',
    'transitionMs = 0',
    `bg360Quality = ${quality}`,
    '[bg]',
    `first file=assets/360/${first}-360.css 360 quality=${quality}`,
    `second file=assets/360/second-360.css 360 quality=${quality}`,
    '[scene]',
    'scene intro',
    'bg first scroll',
    '"Первая панорама"',
    'bg second scroll',
    '"Вторая панорама"'
  ].join('\n');
  return `window.STORY_TEXT = ${JSON.stringify(story)};\n`;
}

// Отдаёт только файлы из изолированной копии проекта с настоящими MIME, включая CSS-документы и Worker.
async function serveFixture(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  const filePath = path.resolve(fixtureRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
  const relativePath = path.relative(fixtureRoot, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(filePath);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
    response.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(body);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' }).end();
  }
}

// Копирует runtime без пользовательских сценариев и ассетов, чтобы file:// проверял реальные файлы без перехвата запросов.
test.beforeAll(async function prepareLocalMediaFixture() {
  await mkdir(fixtureParent, { recursive: true });
  fixtureRoot = await mkdtemp(path.join(fixtureParent, 'project-'));
  await Promise.all(['engine', 'lib', 'index.html'].map(
    // Копирует только обязательные каталоги и точку входа runtime.
    function copyRuntime(relativePath) {
      return cp(path.join(repositoryRoot, relativePath), path.join(fixtureRoot, relativePath), { recursive: true });
    }
  ));
  await mkdir(path.join(fixtureRoot, 'assets/360'), { recursive: true });
  for (const quality of ['normal', 'mobile']) {
    const suffix = quality === 'mobile' ? '-mobile' : '';
    for (const name of ['first', 'second', 'invalid']) {
      const css = createPanoramaCss(quality);
      await writeFixture(`assets/360/${name}-360${suffix}.css`, name === 'invalid' ? css.replace('vn360-css-pack-v1', 'invalid-schema') : css);
    }
  }
  await writeFile(path.join(fixtureRoot, 'assets/flat.png'), Buffer.from(greenPixel, 'base64'));
  // Верхняя полоса отличает целую обложку от увеличенного фрагмента её середины.
  const portrait = new PNG({ width: 256, height: 384 });
  portrait.data.fill(Buffer.from([40, 100, 220, 255]));
  portrait.data.fill(Buffer.from([255, 190, 40, 255]), 0, portrait.width * 128 * 4);
  await writeFile(path.join(fixtureRoot, 'assets/portrait.png'), PNG.sync.write(portrait));
  await writeFixture('assets/360/graph-360.css', createPanoramaCss('normal', `data:image/png;base64,${greenPixel}`));
  server = createServer(function handleFixtureRequest(request, response) {
    // Ошибка служебного запроса завершает только его ответ.
    serveFixture(request, response).catch(function handleServerFailure() { response.destroy(); });
  });
  // Дожидается выделения свободного порта вместо конфликта с общим E2E-сервером.
  await new Promise(function listenFixture(resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  httpOrigin = `http://127.0.0.1:${server.address().port}`;
});

// Закрывает сервер и удаляет только созданный этим worker каталог внутри .playwright.
test.afterAll(async function cleanLocalMediaFixture() {
  if (server) {
    // Освобождает порт после закрытия браузерных страниц.
    await new Promise(function closeFixture(resolve) { server.close(resolve); });
  }
  if (fixtureRoot && path.dirname(fixtureRoot) === fixtureParent && path.basename(fixtureRoot).startsWith('project-')) {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

// Возвращает один и тот же проект через реальный file:// либо локальный HTTP.
function fixtureUrl(protocol) {
  return protocol === 'file' ? pathToFileURL(path.join(fixtureRoot, 'index.html')).href : `${httpOrigin}/`;
}

// Дожидается видимой WebGL-панорамы и завершения всех временных загрузчиков.
async function expectPanoramaReady(page, text) {
  await expect(page.locator('#textBox')).toHaveText(text);
  await expect(page.locator('#bg360Layer')).not.toHaveClass(/hidden/);
  await expect(page.locator('canvas#bg360Layer')).toBeVisible();
  await expect(page.locator('iframe[data-bg360-css-pack-loader]')).toHaveCount(0);
}

// Наблюдает загрузчики через DOM и отделяет ошибки JavaScript от сообщений браузера о запрете чтения iframe.
async function observeLocalMedia(page) {
  // Регистрирует события в новом документе до запуска движка, в том числе после F5.
  await page.addInitScript(function installLocalMediaObservers() {
    window.__localMediaCssLoads = [];
    window.__localMediaErrors = [];
    // WebKit может передать диагностическое сообщение о проверке origin в pageerror без исключения в сценарии.
    window.addEventListener('error', function recordRuntimeError(event) {
      if (event instanceof ErrorEvent) window.__localMediaErrors.push(event.message);
    });
    // Учитывает также асинхронный отказ, дошедший до окна без обработчика.
    window.addEventListener('unhandledrejection', function recordUnhandledRejection(event) {
      window.__localMediaErrors.push(String(event.reason));
    });
    // Сохраняет пути до удаления временных iframe самим контроллером.
    const observer = new MutationObserver(function recordPanoramaFrames(records) {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && node.matches('iframe[data-bg360-css-pack-loader]')) {
            window.__localMediaCssLoads.push(node.getAttribute('data-bg360-css-pack-loader'));
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
}

// Возвращает наблюдения текущего документа перед перезагрузкой или закрытием страницы.
async function readLocalMediaObservations(page) {
  // Копирует журнал загрузок и фактические ошибки сценария из окна тестовой страницы.
  return page.evaluate(function copyObservations() {
    return { requests: window.__localMediaCssLoads, errors: window.__localMediaErrors };
  });
}

// Положение пикселя задаётся относительно рамки, чтобы обнаружить сдвиг вложенного рисунка.
function graphPixelAt(screenshot, bounds, horizontalRatio, verticalRatio) {
  if (!bounds) return [];
  const x = Math.floor(bounds.x + bounds.width * horizontalRatio);
  const y = Math.floor(bounds.y + bounds.height * verticalRatio);
  if (x < 0 || y < 0 || x >= screenshot.width || y >= screenshot.height) return [];
  const index = (y * screenshot.width + x) * 4;
  return Array.from(screenshot.data.subarray(index, index + 4));
}

// Читает пиксель готовой страницы, не прокручивая граф и не меняя положение его узлов.
async function readGraphPixel(page, locator, verticalRatio) {
  const bounds = await locator.boundingBox();
  const screenshot = PNG.sync.read(await page.screenshot({ animations: 'disabled', scale: 'css' }));
  return graphPixelAt(screenshot, bounds, 0.5, verticalRatio);
}

// Сверяет все рамки на одном снимке. Координаты самих img в WebKit могут быть верны даже при ошибке отрисовки.
async function expectGraphMarkers(page, view, phase) {
  const frames = [
    ['.bgw:not(.bg360w)', flatColor],
    ['.bg360w', panoramaColor],
    ['.cew', portraitColor],
    ['.game-card-image-wrap', coverColor]
  ];
  if (view === 'Full') {
    frames.push(['.scene-bg-frame:not(.scene-bg360-frame)', flatColor], ['.scene-bg360-frame', panoramaColor]);
  }
  const screenshot = PNG.sync.read(await page.screenshot({ animations: 'disabled', scale: 'css' }));
  for (const [selector, color] of frames) {
    const bounds = await page.locator('#mermaidGraph ' + selector).boundingBox();
    const label = `${view} / ${phase} / ${selector}`;
    expect.soft(graphPixelAt(screenshot, bounds, 0.5, 0.5), label + ' центр').toEqual(markerCenter);
    // Проверяем четыре участка вокруг метки в стороне от скруглений и счётчика.
    for (const [x, y] of [[0.26, 0.26], [0.74, 0.26], [0.26, 0.68], [0.74, 0.68]]) {
      expect.soft(graphPixelAt(screenshot, bounds, x, y), `${label} (${x}, ${y})`).toEqual(color);
    }
  }
}

// Проверяет обе вкладки подряд, чтобы после печати не оставались настройки предыдущего графа.
test('PDF обоих графов с локальными миниатюрами и восстановлением масштаба', async function({ page, browserName }) {
  await writeGraphPdfFixture(fixtureRoot);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(fixtureUrl('file'));
  await expect(page.locator('#textBox')).toHaveText('Открытие графа');
  const title = await page.title();
  // Системный диалог не управляется из теста. Проверяем вызов и печатные стили до afterprint.
  await page.evaluate(function interceptPrint() {
    window.printCalls = 0;
    // Safari должен получить готовые изображения уже в момент вызова печати.
    window.print = function countPrint() {
      window.printCalls++;
      window.printPanoramas = [];
      for (const image of document.querySelectorAll('#mermaidGraph img.graph-print-panorama')) {
        window.printPanoramas.push([image.complete, image.naturalWidth, image.naturalHeight, image.src.startsWith('data:image/png;base64,')]);
      }
    };
  });
  await page.locator('#btnStats').click();
  const button = page.locator('#btnPrintGraph');
  await expect(button).toBeHidden();
  for (const [index, view] of ['Full', 'Resources'].entries()) {
    await page.locator('#btnShow' + view + 'Graph').click();
    await expect(page.locator('#graphLoadProgressText')).toHaveText('Graph images loaded');
    await expect(button).toHaveText('🖨 Напечатать/сохранить в PDF');
    await expect(button).toBeEnabled();
    await expect(page.locator('#mermaidGraph .game-thumbnail')).toHaveAttribute('src', /demo\.webp$/);
    await expectGraphMarkers(page, view, 'экран');
    await page.locator('#zoomInBtn').click();
    const zoom = await page.locator('#zoomLevel').textContent();
    await button.click();
    await expect(page).toHaveTitle('graph-' + view.toLowerCase());
    const copies = page.locator('#mermaidGraph img.graph-print-panorama');
    const originals = page.locator('#mermaidGraph img.bg360-graph-thumbnail:not(.graph-print-panorama)');
    const count = view === 'Full' ? 2 : 1;
    await expect(copies).toHaveCount(count);
    await expect(originals).toHaveCount(count);
    await expect(copies.first()).toBeHidden();
    await expect(originals.first()).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#graphControls')).toBeHidden();
    await expect(page.locator('#panzoomContent')).toHaveCSS('transform', 'none');
    for (let i = 0; i < count; i++) {
      await expect(copies.nth(i)).toBeVisible();
      await expect(originals.nth(i)).toBeHidden();
    }
    await expect(page.locator('#mermaidGraph .game-thumbnail')).toBeVisible();
    await expectGraphMarkers(page, view, 'печать');
    // Печатная область совпадает с листом, даже когда на экране граф увеличен.
    const print = await page.evaluate(function readPrintLayout() {
      const rect = document.querySelector('#mermaidGraph > svg').getBoundingClientRect();
      return {
        calls: window.printCalls,
        panoramas: window.printPanoramas,
        size: [Math.round(rect.width), Math.round(rect.height)],
        rules: document.querySelector('style[media="print"]').textContent
      };
    });
    expect(print.calls).toBe(index + 1);
    expect(print.panoramas).toEqual(Array(count).fill([true, 512, 256, true]));
    expect(print.size).toEqual([1280, 900]);
    expect(print.rules).toContain('6000px');
    // Chromium позволяет дополнительно проверить реальное количество страниц PDF.
    if (browserName === 'chromium') {
      const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true });
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    }
    await page.emulateMedia({ media: 'screen' });
    // Отмена и успешное сохранение завершаются одинаковым событием.
    await page.evaluate(function closePrint() { window.dispatchEvent(new Event('afterprint')); });
    await expect(page).toHaveTitle(title);
    await expect(page.locator('style[media="print"], .graph-print-panorama')).toHaveCount(0);
    await expect(page.locator('#mermaidGraph img.bg360-graph-thumbnail').first()).toBeVisible();
    await expect(page.locator('#zoomLevel')).toHaveText(zoom);
    await expect(button).toBeVisible();
  }
});

// Повторяем запуск с диска и системный пробел из GitHub Actions. Подменяем только сам диалог.
test('запуск печати PDF клавишей пробела в проверке Safari', async function({ page, browserName }) {
  await page.setViewportSize({ width: 1280, height: 900 });
  // Порядок событий показывает, сохранился ли вызов печати внутри обработчика кнопки.
  await page.addInitScript(function recordPrintOrder() {
    window.printOrder = [];
    // События остальных кнопок подготовки графа не относятся к печати.
    window.addEventListener('click', function beginClick(event) {
      if (event.target.id === 'btnPrintGraph') window.printOrder.push('click');
    }, true);
    // На этапе всплытия синхронные обработчики кнопки уже отработали.
    window.addEventListener('click', function endClick(event) {
      if (event.target.id === 'btnPrintGraph') window.printOrder.push('end');
    });
    // Реальное окно и PDF проверяет macOS, здесь фиксируем момент открытия.
    window.print = function observePrint() { window.printOrder.push('print'); };
  });
  for (const view of ['full', 'resources']) {
    // Собираем тот же проект, который готовит задание macOS, в отдельном временном каталоге.
    const directory = path.join(fixtureRoot, 'safari-' + view);
    execFileSync(process.execPath, [path.join(repositoryRoot, 'dev/scripts/safari-pdf/prepare.mjs'), directory, view]);
    await page.goto(pathToFileURL(path.join(directory, view, 'index.html')).href);
    await expect(page).toHaveTitle('VNV-ready-' + view);
    await expect(page.locator('#btnPrintGraph')).toBeFocused();
    // Проверяем и обычную активацию, и потерю фокуса после сигнала готовности.
    if (view === 'resources') await page.locator('#zoomInBtn').focus();
    await page.keyboard.press('Space');
    await expect(page).toHaveTitle('graph-' + view);
    // Каждый запуск должен открыть ровно один диалог, в WebKit — до завершения клика.
    const order = await page.evaluate(function readOrder() { return window.printOrder; });
    expect(order).toHaveLength(3);
    expect(order).toContain('print');
    if (browserName === 'webkit') expect(order).toEqual(['click', 'print', 'end']);
    await page.emulateMedia({ media: 'print' });
    await expectGraphMarkers(page, view === 'full' ? 'Full' : 'Resources', 'печать с клавиатуры');
    await page.emulateMedia({ media: 'screen' });
    // Имитируем закрытие окна для проверки диагностического заголовка.
    await page.evaluate(function closeDialog() { window.dispatchEvent(new Event('afterprint')); });
    await expect(page).toHaveTitle('VNV-afterprint-' + view);
  }
});

// При сбое декодирования одной PNG остальные миниатюры по-прежнему должны печататься.
test('печать PDF с оригиналом панорамы при ошибке печатной копии', async function({ page }) {
  await writeGraphPdfFixture(fixtureRoot);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(fixtureUrl('file'));
  await expect(page.locator('#textBox')).toHaveText('Открытие графа');
  // Отказываем только первой уменьшенной копии, оставляя исправными обе исходные панорамы.
  await page.evaluate(function failFirstPreview() {
    const decode = HTMLImageElement.prototype.decode;
    let failed = false;
    // Имитируем отказ декодера для одного изображения.
    HTMLImageElement.prototype.decode = async function decodePreview() {
      if (!failed && this.classList.contains('graph-print-panorama')) {
        failed = true;
        throw new Error('Ошибка декодирования тестовой копии');
      }
      return decode.call(this);
    };
    // Отмечаем, что печать состоялась и при частичной ошибке.
    window.print = function markPrint() { window.printStarted = true; };
  });
  await page.locator('#btnStats').click();
  await page.locator('#btnShowFullGraph').click();
  await page.locator('#btnPrintGraph').click();
  // Дожидаемся штатного вызова печати, затем сверяем пиксели обеих панорам.
  await page.waitForFunction(function didPrint() { return window.printStarted; });
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#mermaidGraph img.graph-print-panorama')).toHaveCount(1);
  await expectGraphMarkers(page, 'Full', 'отказ одной копии');
});

// Уход со вкладки во время декодирования не должен открывать печать поверх текстовой статистики.
test('отмена подготовки PDF при закрытии графа', async function({ page, browserName }) {
  await writeGraphPdfFixture(fixtureRoot);
  await page.goto(fixtureUrl('file'));
  await expect(page.locator('#textBox')).toHaveText('Открытие графа');
  await page.locator('#btnStats').click();
  const title = await page.title();
  // Удерживаем только печатную копию, не задерживая загрузку самого графа.
  await page.evaluate(function pausePrintImage() {
    window.printCalls = 0;
    // Учитываем даже запоздавший вызов системного диалога.
    window.print = function countPrint() { window.printCalls++; };
    const decode = HTMLImageElement.prototype.decode;
    // Позволяем закрыть граф между декодированием и передачей картинки движку.
    HTMLImageElement.prototype.decode = async function holdPreview() {
      await decode.call(this);
      if (this.classList.contains('graph-print-panorama')) {
        // Тест сам разрешит продолжение после смены вкладки.
        await new Promise(function waitForClose(resolve) { window.resumePreview = resolve; });
      }
    };
  });
  await page.locator('#btnShowResourcesGraph').click();
  const button = page.locator('#btnPrintGraph');
  // В WebKit подготовка идёт до разрешения печати, в остальных браузерах — после нажатия.
  if (browserName !== 'webkit') await button.click();
  // Приостанавливаем проверку до первого запроса на декодирование печатной копии.
  await page.waitForFunction(function previewIsPending() { return Boolean(window.resumePreview); });
  if (browserName === 'webkit') await expect(button).toBeDisabled();
  await page.locator('#btnShowText').click();
  // Даём завершиться цепочке промисов старого графа.
  const calls = await page.evaluate(async function resumeAfterClose() {
    window.resumePreview();
    await new Promise(requestAnimationFrame);
    return window.printCalls;
  });
  expect(calls).toBe(0);
  await expect(button).toBeDisabled();
  await expect(page).toHaveTitle(title);
  await expect(page.locator('style[media="print"], .graph-print-panorama, html.printing-graph')).toHaveCount(0);
});

for (const protocol of ['file', 'http']) {
  // Снимает пиксели в ячейках Mermaid: naturalWidth может быть верным даже при сдвиге отрисовки WebKit.
  test(`миниатюры сцен нарисованы внутри узлов графа: ${protocol}`, async function({ page, browserName }) {
    const story = [
      '[meta]', 'startScene = intro', 'mode = debug', 'autosave = false', 'transition = none',
      '[bg]', 'flat file=assets/flat.png', 'pano file=assets/360/graph-360.css 360 quality=normal',
      '[scene]', 'scene intro', '"Открытие графа"', 'goto flatScene',
      'scene flatScene', 'bg flat', '"Обычный фон"', 'goto panoScene',
      'scene panoScene', 'bg pano', '"Панорама"'
    ].join('\n');
    await writeFixture('story.js', `window.STORY_TEXT = ${JSON.stringify(story)};\n`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(fixtureUrl(protocol));
    await expect(page.locator('#textBox')).toHaveText('Открытие графа');
    await page.locator('#btnStats').click();
    await page.locator('#btnShowFullGraph').click();
    await expect(page.locator('#graphLoadProgressText')).toHaveText('Graph images loaded');

    for (const id of ['flat', 'pano']) {
      const thumbnail = page.locator(`#mermaidGraph img.scene-bg-thumbnail[data-id="${id}"]`);
      await expect(thumbnail).toHaveJSProperty('naturalWidth', 1);
      // Дожидается центрирования графа и подтверждает отрисовку внутри узла.
      await expect.poll(async function readThumbnailPixel() {
        return readGraphPixel(page, thumbnail, 0.5);
      }, { message: id }).toEqual([0, 255, 66, 255]);

      if (browserName === 'webkit') {
        if (id === 'pano') {
          // Воспроизводит масштаб, при котором WebKit передаёт событие SVG вместо содержимого подписи.
          await thumbnail.evaluate(function routePointerToSvg(image) {
            image.closest('foreignObject').style.pointerEvents = 'none';
          });
        }
        const frame = page.locator(`#mermaidGraph .scene-bg-frame:has(> img[data-id="${id}"])`);
        const originalBounds = await frame.boundingBox();
        // Использует координаты видимой рамки, даже если WebKit адресует событие корневому SVG.
        await page.mouse.move(originalBounds.x + originalBounds.width / 2, originalBounds.y + originalBounds.height / 2);
        const preview = page.locator('#panzoomWrapper > canvas.graph-thumbnail-preview');
        await expect(preview).toBeVisible();
        expect((await preview.boundingBox()).width).toBeGreaterThan(originalBounds.width * 2);
        expect(await frame.boundingBox()).toEqual(originalBounds);
        // Проверяет растровое содержимое увеличенного кадра, включая панораму с освобождённым Blob URL.
        await expect.poll(async function readPreviewPixel() {
          return readGraphPixel(page, preview, 0.75);
        }, { message: id }).toEqual([0, 255, 66, 255]);
        await page.mouse.move(2, 2);
        await expect(preview).toHaveCount(0);
      }
    }
    await expect(page.locator('iframe[data-bg360-css-pack-loader]')).toHaveCount(0);
  });

  for (const view of ['Full', 'Resources']) {
    // Проверяет отрисовку внутри рамок, даже когда WebKit сообщает верные координаты смещённых слоёв.
    test(`портреты и обложки в узлах графа: ${view}, ${protocol}`, async function({ page, browserName }) {
      const story = [
        '[meta]', 'startScene = intro', 'mode = debug', 'autosave = false', 'transition = none',
        '[bg]', 'flat file=assets/flat.png',
        '[char]', 'anna emotion=neutral file=assets/portrait.png name="Анна"', 'anna emotion=smile file=assets/portrait.png',
        '[game]', 'demo file=assets/game.html cover=assets/portrait.png title="Игра"',
        '[scene]', 'scene intro', '"Открытие графа"', 'bg flat', 'show anna neutral', '"Портрет"'
      ].join('\n');
      await writeFixture('story.js', `window.STORY_TEXT = ${JSON.stringify(story)};\n`);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(fixtureUrl(protocol));
      await expect(page.locator('#textBox')).toHaveText('Открытие графа');
      await page.locator('#btnStats').click();
      await page.locator(`#btnShow${view}Graph`).click();
      await expect(page.locator('#graphLoadProgressText')).toHaveText('Graph images loaded');

      const frame = page.locator('#mermaidGraph .cew').first();
      const cover = page.locator('#mermaidGraph .game-card-image-wrap');
      // Дожидается центрирования графа и проверяет портрет в ячейке персонажа.
      await expect.poll(async function readPortraitPixel() {
        return readGraphPixel(page, frame, 0.5);
      }).toEqual([40, 100, 220, 255]);
      expect(await readGraphPixel(page, cover, 0.2)).toEqual([255, 190, 40, 255]);
      const portrait = await frame.locator('img').boundingBox();
      const counter = await frame.locator('.cec').boundingBox();
      expect(counter.y + counter.height).toBeLessThanOrEqual(portrait.y + portrait.height);
      expect(counter.x + counter.width).toBeLessThanOrEqual(portrait.x + portrait.width);

      if (browserName === 'webkit') {
        // Наведение увеличивает рисунок в отдельном слое без перемещения ячейки графа.
        const bounds = await frame.boundingBox();
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        const preview = page.locator('#panzoomWrapper > canvas.graph-thumbnail-preview');
        await expect(preview).toBeVisible();
        expect((await preview.boundingBox()).width).toBeGreaterThan(bounds.width * 2);
        expect(await readGraphPixel(page, preview, 0.5)).toEqual([40, 100, 220, 255]);
        await page.mouse.move(2, 2);
        await expect(preview).toHaveCount(0);
        expect(await frame.boundingBox()).toEqual(bounds);
        expect(await readGraphPixel(page, frame, 0.5)).toEqual([40, 100, 220, 255]);
      }
    });
  }

  for (const quality of ['normal', 'mobile']) {
    // Проверяет оба качества, смену фона, повторный старт и F5 с фактической загрузкой CSS.
    test(`локальные панорамы: ${protocol}, ${quality}, переход и перезапуск`, async function({ page }) {
      const warnings = [];
      // Отказ CSS или WebGL делает видимость старого слоя недостаточным доказательством успеха.
      page.on('console', function capturePanoramaWarnings(message) {
        if (message.type() === 'warning' && message.text().includes('[BG360]')) warnings.push(message.text());
      });
      await observeLocalMedia(page);
      await writeFixture('story.js', createStory(quality));
      await page.goto(fixtureUrl(protocol));
      await expectPanoramaReady(page, 'Первая панорама');
      await page.waitForTimeout(350);
      await page.locator('#dialog').click();
      await expectPanoramaReady(page, 'Вторая панорама');
      await page.locator('#btnRestart').click();
      await expectPanoramaReady(page, 'Первая панорама');
      // Сохраняет наблюдения текущего документа перед F5.
      const beforeReload = await readLocalMediaObservations(page);
      await page.reload();
      await expectPanoramaReady(page, 'Первая панорама');
      const afterReload = await readLocalMediaObservations(page);
      const requests = [...beforeReload.requests, ...afterReload.requests];
      const suffix = quality === 'mobile' ? '-mobile' : '';
      // Подтверждает фактический переход ко второму пакету, а не видимость предыдущей панорамы.
      expect(requests.some(function requestedSecond(url) { return url.endsWith(`/second-360${suffix}.css`); })).toBe(true);
      // Каждый созданный загрузчик должен использовать только запрошенное качество.
      expect(requests.every(function requestedQuality(url) { return quality === 'mobile' ? url.endsWith('-mobile.css') : !url.endsWith('-mobile.css'); })).toBe(true);
      expect(warnings).toEqual([]);
      expect([...beforeReload.errors, ...afterReload.errors]).toEqual([]);
    });
  }

  for (const invalidKind of ['missing', 'invalid']) {
    // Отличает отсутствие файла от неверной схемы и проверяет удаление iframe после обоих отказов.
    test(`причина отказа CSS: ${protocol}, ${invalidKind}`, async function({ page }) {
      // Firefox может не послать событие ошибки file:// iframe; тогда действует штатный таймаут загрузчика 30 с.
      test.setTimeout(45_000);
      const warnings = [];
      // Сохраняет полное предупреждение движка, включая аргумент с причиной.
      page.on('console', function captureLoadWarning(message) {
        if (message.type() === 'warning' && message.text().includes('[BG360] CSS-пакет панорамы недоступен:')) warnings.push(message.text());
      });
      await writeFixture('story.js', createStory('normal', invalidKind));
      await page.goto(fixtureUrl(protocol));
      // Ожидает завершения асинхронного отказа, а не только показа реплики.
      await expect.poll(function readWarnings() { return warnings.join('\n'); }, { timeout: 35_000 }).toMatch(
        invalidKind === 'invalid' ? /Неподдерживаемая версия CSS-пакета 360\./ : /Не удалось загрузить CSS-пакет|Локальный ресурс не является CSS-пакетом|Истекло время загрузки CSS-пакета/
      );
      expect(warnings.join('\n')).toContain(`${invalidKind}-360.css`);
      await expect(page.locator('iframe[data-bg360-css-pack-loader]')).toHaveCount(0);
      await expect(page.locator('#bg360Layer')).toHaveClass(/hidden/);
    });
  }

  // Настоящий Audio обнаруживает пустой src и MediaError, которые не воспроизводит DOM-заглушка.
  test(`остановка пустого Audio без MediaError: ${protocol}`, async function({ page }) {
    await writeFixture('story.js', createStory('normal'));
    await page.goto(fixtureUrl(protocol));
    await expect(page.locator('#textBox')).toHaveText('Первая панорама');
    // Проверяет немедленный сброс и отложенные события error после повторных остановок.
    const result = await page.evaluate(async function stopRealAudioRepeatedly() {
      const bgm = new Audio();
      const errors = [];
      // Сохраняет ошибки до того, как обработчики могли бы сбросить MediaError.
      bgm.addEventListener('error', function captureAudioError() { errors.push(bgm.error && bgm.error.code); });
      const controller = window.VN_AUDIO_CONTROLLER.createAudioController({ bgm, sfx: new Audio() });
      for (let attempt = 0; attempt < 3; attempt++) {
        controller.stopBgmImmediate();
        // Даёт браузеру обработать задачу выбора медиаресурса после изменения источника.
        await new Promise(function waitForMediaEvents(resolve) { setTimeout(resolve, 100); });
      }
      const snapshot = { src: bgm.getAttribute('src'), currentSrc: bgm.currentSrc, currentTime: bgm.currentTime, networkState: bgm.networkState, error: bgm.error && bgm.error.code, errors };
      controller.dispose();
      return snapshot;
    });
    expect(result).toEqual({ src: null, currentSrc: '', currentTime: 0, networkState: 0, error: null, errors: [] });
  });
}
