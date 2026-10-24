import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import {
  getRepositoryRoot,
  loadStoryFixture,
  loadStoryTextFromScript,
  runStoryLoader
} from './helpers/run-story-loader.mjs';

// Собирает минимальный корректный сценарий для изолированной проверки одного meta-заголовка.
function createMinimalStory(titleLine) {
  return [
    '[meta]',
    titleLine,
    'startScene = intro',
    'lang = ru',
    '',
    '[scene]',
    'scene intro',
    '"Текст"'
  ].join('\n');
}

// Подтверждает, что версия грамматики принадлежит парсеру и не требует поля внутри пользовательского сценария.
test('парсер сообщает версию DSL без метаданных story.js', async function() {
  const result = await runStoryLoader(createMinimalStory('title = "Моя история"'));

  assert.equal(result.errors.length, 0);
  assert.equal(result.dslVersion, 1);
  assert.equal(Object.hasOwn(result.story.meta, 'dslVersion'), false);
});

// Фиксирует рекомендуемый формат title и защищает удаление внешних двойных кавычек от регрессии.
test('парсер убирает двойные кавычки вокруг title', async function() {
  const result = await runStoryLoader(createMinimalStory('title = "Моя история"'));

  assert.equal(result.errors.length, 0);
  assert.ok(result.story);
  assert.equal(result.story.meta.title, 'Моя история');
});

// Сохраняет поддержку старых новелл, где строковый title записан без кавычек.
test('парсер сохраняет title без кавычек', async function() {
  const result = await runStoryLoader(createMinimalStory('title = Моя старая история'));

  assert.equal(result.errors.length, 0);
  assert.ok(result.story);
  assert.equal(result.story.meta.title, 'Моя старая история');
});

// Проверяет дополнительный допустимый вариант с парными одинарными кавычками.
test('парсер убирает одинарные кавычки вокруг title', async function() {
  const result = await runStoryLoader(createMinimalStory("title = 'Моя история'"));

  assert.equal(result.errors.length, 0);
  assert.ok(result.story);
  assert.equal(result.story.meta.title, 'Моя история');
});

// Защищает совместимость устаревших секций и старого формата menu со стрелками.
test('парсер принимает legacy-сценарий', async function() {
  const storyText = await loadStoryFixture('legacy.story.txt');
  const result = await runStoryLoader(storyText, { sourceName: 'legacy.story.txt' });

  assert.equal(result.errors.length, 0);
  assert.ok(result.story);
  assert.equal(result.story.meta.title, 'Старая история');
  assert.equal(result.story.scenes.length, 2);
  assert.equal(result.story.scenes[0].actions[1].choices[0].goto, 'ending');
});

// Разбирает реальный демонстрационный сценарий, чтобы изменения грамматики не ломали поставляемый пример.
test('story-example.js проходит полный разбор', async function() {
  const storyText = await loadStoryTextFromScript('story-example.js');
  const result = await runStoryLoader(storyText, { sourceName: 'story-example.js' });

  assert.equal(result.errors.length, 0);
  assert.ok(result.story);
  assert.equal(result.story.meta.title, 'Вуз: демо-новелла с выбором');
  assert.equal(result.story.meta.engine.gameSandbox, 'strict');
  assert.ok(result.story.scenes.length > 0);
});

// Обходит все уровни меню и условий, чтобы вложенные ссылки демо проверялись наравне с основными.
function* walkExampleActions(actions) {
  for (const action of actions || []) {
    yield action;
    for (const choice of action.choices || []) yield* walkExampleActions(choice.actions);
    for (const branch of action.branches || []) yield* walkExampleActions(branch.actions);
    yield* walkExampleActions(action.elseActions);
  }
}

// Собирает все объявленные файлы, включая неиспользуемые ресурсы, запасные изображения и обложки.
function collectExampleResourcePaths(story) {
  const paths = new Set();
  for (const group of ['backgrounds', 'audio', 'videos', 'games']) {
    for (const asset of Object.values(story.assets[group] || {})) {
      if (typeof asset === 'string') {
        paths.add(asset);
      } else {
        for (const field of ['file', 'fallback', 'poster', 'cover']) {
          if (asset[field]) paths.add(asset[field]);
        }
      }
    }
  }
  for (const character of Object.values(story.assets.characters || {})) {
    for (const image of Object.values(character.images || {})) paths.add(image);
  }
  for (const scene of story.scenes) {
    for (const action of walkExampleActions(scene.actions)) {
      const background = story.assets.backgrounds[action.bgId];
      const file = typeof background === 'string' ? background : background?.file;
      // Явный mobile требует своего файла; необязательные оптимизированные варианты здесь не проверяются.
      if (action.type === 'bg' && action.quality === 'mobile' && /-360\.css$/.test(file || '')) {
        paths.add(file.replace(/-360\.css$/, '-360-mobile.css'));
      }
    }
  }
  return paths;
}

// Не позволяет отсутствующему файлу персонажа или другого объявленного ресурса попасть в поставляемое демо.
test('story-example.js ссылается на существующие файлы ресурсов', async function() {
  const storyText = await loadStoryTextFromScript('story-example.js');
  const { story, errors } = await runStoryLoader(storyText, { sourceName: 'story-example.js' });
  assert.deepEqual(errors, []);
  assert.ok(story);

  for (const resourcePath of collectExampleResourcePaths(story)) {
    const metadata = await stat(path.join(getRepositoryRoot(), resourcePath));
    assert.ok(metadata.isFile(), 'Ресурс демо должен быть файлом: ' + resourcePath);
  }
});

// Проверяет регистр ссылок на ресурсы и эмоции во всех ветках, не полагаясь на запасное поведение runtime.
test('story-example.js использует объявленные ресурсы во вложенных действиях', async function() {
  const storyText = await loadStoryTextFromScript('story-example.js');
  const { story, errors } = await runStoryLoader(storyText, { sourceName: 'story-example.js' });
  assert.deepEqual(errors, []);
  assert.ok(story);

  const fields = {
    bgId: 'backgrounds',
    charId: 'characters',
    charVar: 'characters',
    gameId: 'games',
    videoId: 'videos'
  };
  const aliasGroups = { bg: 'backgrounds', ch: 'characters', audio: 'audio' };
  for (const scene of story.scenes) {
    for (const action of walkExampleActions(scene.actions)) {
      const context = scene.id + ' / ' + action.type;
      for (const [field, group] of Object.entries(fields)) {
        const id = action[field];
        if (id) assert.ok(Object.hasOwn(story.assets[group], id), context + ': неизвестный ' + group + ' ' + id);
      }
      if (typeof action.src === 'string' && action.src.startsWith('@')) {
        const alias = action.src.match(/^@([^.]+)\.(.+)$/);
        assert.ok(alias && aliasGroups[alias[1]], context + ': неизвестный тип ссылки ' + action.src);
        assert.ok(Object.hasOwn(story.assets[aliasGroups[alias[1]]], alias[2]), context + ': неизвестный ресурс ' + action.src);
      }
      if (action.type === 'char' && action.charId && action.emotion) {
        assert.ok(Object.hasOwn(story.assets.characters[action.charId].images, action.emotion), context + ': неизвестная эмоция ' + action.emotion);
      }
    }
  }
});

// Не позволяет потерять авторский набор слов из-за размещения data в неподдерживаемом поле реестра игр.
test('story-example.js передаёт данные словесной игры в команду запуска', async function() {
  const storyText = await loadStoryTextFromScript('story-example.js');
  const { story, errors } = await runStoryLoader(storyText, { sourceName: 'story-example.js' });
  assert.deepEqual(errors, []);
  assert.ok(story);

  let launch = null;
  for (const scene of story.scenes) {
    for (const action of walkExampleActions(scene.actions)) {
      if (action.type === 'game' && action.gameId === 'gmWordSearchAlgo') launch = action;
    }
  }
  assert.ok(launch, 'В демо должен существовать сюжетный запуск поиска слов.');
  assert.equal(typeof launch.params.data, 'string', 'Авторские данные должны передаваться через gameInit.');
  assert.match(launch.params.data, /^fmt=wsg-text(?:-b64xor)?;/);
});

// Сохраняет в поставляемом реестре только игры сюжетных маршрутов; локальные заготовки не должны становиться частью демо.
test('story-example.js не оставляет игры вне сюжетных маршрутов', async function() {
  const storyText = await loadStoryTextFromScript('story-example.js');
  const { story, errors } = await runStoryLoader(storyText, { sourceName: 'story-example.js' });
  assert.deepEqual(errors, []);
  assert.ok(story);

  const usedGames = new Set();
  for (const scene of story.scenes) {
    for (const action of walkExampleActions(scene.actions)) {
      if (action.type === 'game') usedGames.add(action.gameId);
    }
  }
  assert.deepEqual(Object.keys(story.assets.games).sort(), Array.from(usedGames).sort());
});
