'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ObjectId } = require('mongodb');
const { buildCommentTree, createBlogApp, createTtlCache, parseLocation, parsePagination, slugify } = require('./server');

test('web pages are served from the project root without exposing other files', async () => {
  const app = createBlogApp({ collection: () => ({}) });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  try {
    const { port } = server.address();
    const pages = [
      ['/', 'ТехноБлог'],
      ['/login', 'Раді вас бачити'],
      ['/about', 'Знання ростуть, коли ними діляться.']
    ];

    for (const [url, expectedText] of pages) {
      const response = await fetch(`http://127.0.0.1:${port}${url}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      assert.ok((await response.text()).includes(expectedText));
    }

    const sourceFile = await fetch(`http://127.0.0.1:${port}/server.js`);
    assert.equal(sourceFile.status, 404);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('slugify transliterates Ukrainian titles into URL-safe slugs', () => {
  assert.equal(slugify('Бази даних: MongoDB!'), 'bazy-danykh-mongodb');
});

test('comment tree nests replies and preserves orphaned comments as roots', () => {
  const rootId = new ObjectId();
  const replyId = new ObjectId();
  const orphanParentId = new ObjectId();
  const tree = buildCommentTree([
    { comment_id: rootId, parent_comment_id: null, created_at: new Date('2026-01-01') },
    { comment_id: replyId, parent_comment_id: rootId, created_at: new Date('2026-01-02') },
    { comment_id: new ObjectId(), parent_comment_id: orphanParentId, created_at: new Date('2026-01-03') }
  ]);

  assert.equal(tree.length, 2);
  assert.equal(tree[0].replies.length, 1);
  assert.equal(tree[0].replies[0].comment_id, replyId);
});

test('pagination applies defaults and bounds the requested page size', () => {
  assert.deepEqual(parsePagination('0', '500'), {
    page: 1,
    pageSize: 50,
    skip: 0
  });
  assert.deepEqual(parsePagination('3', '10'), {
    page: 3,
    pageSize: 10,
    skip: 20
  });
});

test('location defaults to Lutsk and rejects incomplete or out-of-range coordinates', () => {
  assert.deepEqual(parseLocation('', ''), [25.3254, 50.7472]);
  assert.deepEqual(parseLocation(undefined, undefined), [25.3254, 50.7472]);
  assert.deepEqual(parseLocation('24.0297', '49.8397'), [24.0297, 49.8397]);
  assert.throws(() => parseLocation('24.0297', ''), { status: 400 });
  assert.throws(() => parseLocation('200', '10'), { status: 400 });
  assert.throws(() => parseLocation('10', 'north'), { status: 400 });
});

test('TTL cache reuses a value until it expires and then reloads it', async () => {
  const cache = createTtlCache({ ttlMs: 20 });
  let calls = 0;
  const load = async () => ++calls;

  assert.equal(await cache.get('key', load), 1);
  assert.equal(await cache.get('key', load), 1);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(await cache.get('key', load), 2);
});
