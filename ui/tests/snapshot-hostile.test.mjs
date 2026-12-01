// The GAP Companion viewer shows files a program uploaded, and a share link shows them to anyone
// (gap-companion docs/PAGES.md § Share links). So the snapshot engine fetches only a page's own
// file names, sizes nothing by a month's own claim, keeps no failed load, and reads the manifest
// again once a file has gone with a new publish.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createEngine} from '../src/lib/snapshot/engine.js';

const month = {
  format: 1, month: 'm', n: 1,
  dict: {tsum: ['t'], build: ['global'], skillType: [''], scriptVersion: ['1'], device: ['d'], source: ['x'], settings: ['{}']},
  at: [1764547200], tsum: [0], build: [0], skillType: [0], scriptVersion: [0], device: [0], source: [0], settings: [0],
  duration: [60], score: [1], baseCoins: [1], finalCoins: [1], medals: [0], items: [0],
};
const manifestOf = (file, extra = {}) => ({
  months: [{month: 'm', file, first: '2025-12-01 00:00:00', last: '2025-12-01 00:00:00'}],
  medalTsums: [],
  ...extra,
});

// files: name → value, or a function of the name; undefined is a 404, an Error is thrown.
function loader(files) {
  const asked = [];
  return {
    asked,
    async json(name) {
      asked.push(name);
      const v = typeof files === 'function' ? files(name) : files[name];
      if (v === undefined) throw new Error(`${name}: 404`);
      if (v instanceof Error) throw v;
      return structuredClone(v);
    },
  };
}

test('fetches only file names, never a URL or a path a manifest gives', async () => {
  for (const file of ['https://evil.test/x.json', '//evil.test/x.json', '../x.json', 'a/b.json', 'X.JSON', 42]) {
    const l = loader({'manifest.json': manifestOf(file)});
    await assert.rejects(createEngine(l).call('summary', {}), /bad file name/);
    assert.deepEqual(l.asked, ['manifest.json']);
  }
  const l = loader({'manifest.json': manifestOf('m.json', {owned: [{device: '', build: 'global', file: 'https://evil.test/o.json'}]}), 'm.json': month});
  await assert.rejects(createEngine(l).call('owned', {device: '', build: 'global'}), /bad file name/);
  assert.ok(!l.asked.some(n => String(n).includes('evil')));
});

test('refuses a month claiming more rounds than it holds', async () => {
  for (const n of [1e9, -1, 1.5, '1', 2]) {
    const l = loader({'manifest.json': manifestOf('m.json'), 'm.json': {...month, n}});
    await assert.rejects(createEngine(l).call('summary', {}), /bad month file/);
  }
  // A column shorter than its rounds, one that isn't a list, or no dictionary.
  for (const bad of [{items: []}, {score: 'x'}, {dict: null}]) {
    const l = loader({'manifest.json': manifestOf('m.json'), 'm.json': {...month, ...bad}});
    await assert.rejects(createEngine(l).call('summary', {}), /bad month file/);
  }
});

test('keeps no failed load: the next call tries again', async () => {
  let fail = true;
  const e = createEngine(loader(name => (name !== 'manifest.json' ? month : fail ? new Error('manifest.json: 503') : manifestOf('m.json'))));
  await assert.rejects(e.call('status'), /503/);
  fail = false;
  assert.equal((await e.call('status')).snapshot, true);
});

test('a file gone after a new publish: the manifest is read again, once', async () => {
  let published = 1;
  const l = loader(name => {
    if (name === 'manifest.json') return manifestOf(published === 1 ? 'old.json' : 'new.json');
    return name === 'new.json' && published === 2 ? month : undefined;
  });
  const e = createEngine(l);
  await e.call('status');
  published = 2;
  await e.call('summary', {});
  assert.deepEqual(l.asked, ['manifest.json', 'old.json', 'manifest.json', 'new.json']);
});
