import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeGraphPdfFixture } from '../../tests/e2e/fixtures/graph-pdf.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const [directory, view] = process.argv.slice(2);
if (!directory || !['full', 'resources'].includes(view)) throw new Error('Нужны рабочий каталог и тип графа');

// Новый каталог исключает повторное использование PDF и попадание в сборку авторских story.js и assets.
await mkdir(directory);
const project = join(directory, view);
await mkdir(project);
for (const file of ['index.html', 'engine', 'lib']) {
  await cp(join(root, file), join(project, file), { recursive: true });
}
await writeGraphPdfFixture(project);
await cp(join(root, 'dev/tests/e2e/fixtures/safari-pdf.js'), join(project, 'user.js'));
