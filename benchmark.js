'use strict';

const { performance } = require('node:perf_hooks');
const { writeFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { MongoClient, ObjectId } = require('mongodb');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?directConnection=true';
const DATABASE_NAME = process.env.BLOG_DB || 'blog_system_lab7';
const SCALE_POSTS = Math.max(10, Number(process.env.BENCH_POSTS) || 2000);
const TRIALS = 5;
const QUERIES_PER_TRIAL = 40;
const TEMP_COLLECTIONS = [
  'benchmark_embedded_posts',
  'benchmark_reference_posts',
  'benchmark_reference_comments',
  'benchmark_reference_users',
  'benchmark_reference_categories'
];

function countOf(result) {
  if (Array.isArray(result)) return result.length;
  if (typeof result?.affected === 'number') return result.affected;
  if (typeof result?.modifiedCount === 'number') return result.modifiedCount;
  if (typeof result?.changes === 'number') return result.changes;
  return result ? 1 : 0;
}

// Перша серія прогріває процес і не враховується; результат — медіана п'яти наступних.
async function measure(operation) {
  const samples = [];
  let resultCount = 0;

  for (let trial = 0; trial < TRIALS + 1; trial++) {
    const start = performance.now();
    let result;
    for (let query = 0; query < QUERIES_PER_TRIAL; query++) {
      result = await operation();
    }
    const elapsed = performance.now() - start;
    if (trial > 0) {
      samples.push(elapsed / QUERIES_PER_TRIAL);
    }
    resultCount = countOf(result);
  }

  samples.sort((left, right) => left - right);
  return {
    medianMsPerQuery: Number(samples[Math.floor(samples.length / 2)].toFixed(3)),
    resultCount
  };
}

// Розмножує реальні пости до потрібного обсягу, щоб усі три моделі отримали однакові дані.
function cloneTimeline(sourcePosts, count) {
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, index) => {
    const { seed_key: ignored, ...base } = sourcePosts[index % sourcePosts.length];
    const commentIds = new Map(base.comments.map(comment => [String(comment.comment_id), new ObjectId()]));
    const publishedAt = new Date(start + index * 3600000);
    return {
      ...base,
      _id: new ObjectId(),
      slug: `${base.slug}-${index}`,
      comments: base.comments.map(comment => ({
        ...comment,
        comment_id: commentIds.get(String(comment.comment_id)),
        parent_comment_id: comment.parent_comment_id
          ? commentIds.get(String(comment.parent_comment_id))
          : null
      })),
      created_at: publishedAt,
      updated_at: publishedAt,
      published_at: publishedAt
    };
  });
}

function buildRelationalDatabase(users, categories, dataset) {
  // Третя модель нормалізує сутності у зв'язані таблиці SQLite для порівняння з MongoDB.
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL
    );
    CREATE TABLE categories (
      category_id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE
    );
    CREATE TABLE posts (
      post_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      author_id TEXT NOT NULL REFERENCES users(user_id),
      category_id TEXT NOT NULL REFERENCES categories(category_id),
      status TEXT NOT NULL,
      published_at TEXT NOT NULL
    );
    CREATE TABLE tags (
      tag_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE post_tags (
      post_id TEXT NOT NULL REFERENCES posts(post_id),
      tag_id INTEGER NOT NULL REFERENCES tags(tag_id),
      PRIMARY KEY (post_id, tag_id)
    );
    CREATE TABLE comments (
      comment_id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(post_id),
      author_id TEXT NOT NULL REFERENCES users(user_id),
      parent_comment_id TEXT REFERENCES comments(comment_id),
      text TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX posts_status_published ON posts(status, published_at DESC, post_id DESC);
    CREATE INDEX posts_author_date ON posts(author_id, published_at DESC);
    CREATE INDEX posts_category_date ON posts(category_id, published_at DESC);
    CREATE INDEX comments_post ON comments(post_id);
  `);

  const insertUser = sql.prepare('INSERT INTO users (user_id, username, role) VALUES (?, ?, ?)');
  const insertCategory = sql.prepare('INSERT INTO categories (category_id, name, slug) VALUES (?, ?, ?)');
  const insertPost = sql.prepare(
    'INSERT INTO posts (post_id, title, excerpt, author_id, category_id, status, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertTag = sql.prepare('INSERT INTO tags (tag_id, name) VALUES (?, ?)');
  const insertPostTag = sql.prepare('INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)');
  const insertComment = sql.prepare(
    'INSERT INTO comments (comment_id, post_id, author_id, parent_comment_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  const tagIds = new Map();
  sql.exec('BEGIN');
  users.forEach(user => insertUser.run(user._id.toHexString(), user.username, user.role));
  categories.forEach(category => insertCategory.run(category._id.toHexString(), category.name, category.slug));
  for (const post of dataset) {
    const postId = post._id.toHexString();
    insertPost.run(
      postId, post.title, post.excerpt, post.author.user_id.toHexString(),
      post.category.category_id.toHexString(), post.status, post.published_at.toISOString()
    );
    for (const tag of post.tags) {
      if (!tagIds.has(tag)) {
        tagIds.set(tag, tagIds.size + 1);
        insertTag.run(tagIds.get(tag), tag);
      }
      insertPostTag.run(postId, tagIds.get(tag));
    }
    for (const comment of post.comments) {
      insertComment.run(
        comment.comment_id.toHexString(), postId, comment.author.user_id.toHexString(),
        comment.parent_comment_id ? comment.parent_comment_id.toHexString() : null,
        comment.text, comment.status, comment.created_at.toISOString()
      );
    }
  }
  sql.exec('COMMIT');
  return sql;
}

function markdownTable(title, header, rows) {
  const lines = [`**${title}**`, '', `| Модель | ${header} | Медіана, мс/запит |`, '|---|---:|---:|'];
  rows.forEach(([name, result]) => {
    lines.push(`| ${name} | ${result.resultCount} | ${result.medianMsPerQuery.toFixed(3)} |`);
  });
  return lines.join('\n');
}

async function main() {
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db(DATABASE_NAME);
    const sourcePosts = await db.collection('posts').find({ status: 'published' }).toArray();
    if (sourcePosts.length < 10) {
      throw new Error('Спочатку виконайте npm run seed: для тесту потрібно щонайменше 10 постів.');
    }
    const users = await db.collection('users').find({}).toArray();
    const categories = await db.collection('categories').find({}).toArray();
    const dataset = cloneTimeline(sourcePosts, SCALE_POSTS);

    for (const name of TEMP_COLLECTIONS) {
      await db.dropCollection(name).catch(() => {});
    }
    const embeddedPosts = db.collection('benchmark_embedded_posts');
    const referencePosts = db.collection('benchmark_reference_posts');
    const referenceComments = db.collection('benchmark_reference_comments');
    const referenceUsers = db.collection('benchmark_reference_users');
    const referenceCategories = db.collection('benchmark_reference_categories');

    // Усі виміри працюють із тимчасовими колекціями: дані застосунку не змінюються.
    await embeddedPosts.insertMany(dataset);
    await embeddedPosts.createIndex({ status: 1, published_at: -1, _id: -1 });
    await embeddedPosts.createIndex({ 'author.user_id': 1 });
    await embeddedPosts.createIndex({ 'comments.author.user_id': 1 });

    await referenceUsers.insertMany(users);
    await referenceCategories.insertMany(categories);
    await referencePosts.insertMany(dataset.map(post => ({
      _id: post._id,
      title: post.title,
      excerpt: post.excerpt,
      author_id: post.author.user_id,
      category_id: post.category.category_id,
      tags: post.tags,
      published_at: post.published_at,
      status: post.status
    })));
    await referenceComments.insertMany(dataset.flatMap(post => post.comments.map(comment => ({
      _id: comment.comment_id,
      post_id: post._id,
      author_id: comment.author.user_id,
      parent_comment_id: comment.parent_comment_id,
      text: comment.text,
      status: comment.status,
      created_at: comment.created_at
    }))));
    await referencePosts.createIndex({ status: 1, published_at: -1, _id: -1 });
    await referenceComments.createIndex({ post_id: 1 });

    const sql = buildRelationalDatabase(users, categories, dataset);

    const target = dataset[Math.floor(dataset.length / 2)];
    const targetHex = target._id.toHexString();
    const renamedUser = sourcePosts[0].author;
    const renamedHex = renamedUser.user_id.toHexString();
    const commentAuthor = users.find(user => user.role === 'reader');
    const commentText = 'Коментар для вимірювання продуктивності запису.';

    // 1. Читання: 10 останніх постів з автором і категорією.
    const listEmbedded = await measure(() => embeddedPosts.find(
      { status: 'published' },
      { projection: { title: 1, excerpt: 1, author: 1, category: 1, published_at: 1 } }
    ).sort({ published_at: -1, _id: -1 }).limit(10).toArray());

    const listReferenced = await measure(() => referencePosts.aggregate([
      { $match: { status: 'published' } },
      { $sort: { published_at: -1, _id: -1 } },
      { $limit: 10 },
      { $lookup: { from: referenceUsers.collectionName, localField: 'author_id', foreignField: '_id', as: 'author' } },
      { $lookup: { from: referenceCategories.collectionName, localField: 'category_id', foreignField: '_id', as: 'category' } },
      { $unwind: '$author' },
      { $unwind: '$category' },
      { $project: { title: 1, excerpt: 1, published_at: 1, 'author.username': 1, 'category.name': 1 } }
    ]).toArray());

    const listStatement = sql.prepare(`
      SELECT p.post_id, p.title, p.excerpt, u.username, c.name, p.published_at
      FROM posts AS p
      JOIN users AS u ON u.user_id = p.author_id
      JOIN categories AS c ON c.category_id = p.category_id
      WHERE p.status = 'published'
      ORDER BY p.published_at DESC, p.post_id DESC
      LIMIT 10
    `);
    const listRelational = await measure(() => listStatement.all());

    // 2. Читання: один пост з автором, категорією, тегами та кількістю коментарів (запит з кроку 7 методички).
    const detailEmbedded = await measure(() => embeddedPosts.aggregate([
      { $match: { _id: target._id } },
      { $project: { title: 1, excerpt: 1, author: 1, category: 1, tags: 1, comments_count: { $size: '$comments' } } }
    ]).toArray());

    const detailReferenced = await measure(() => referencePosts.aggregate([
      { $match: { _id: target._id } },
      { $lookup: { from: referenceUsers.collectionName, localField: 'author_id', foreignField: '_id', as: 'author' } },
      { $lookup: { from: referenceCategories.collectionName, localField: 'category_id', foreignField: '_id', as: 'category' } },
      { $lookup: { from: referenceComments.collectionName, localField: '_id', foreignField: 'post_id', as: 'comments' } },
      { $unwind: '$author' },
      { $unwind: '$category' },
      { $project: { title: 1, excerpt: 1, tags: 1, 'author.username': 1, 'category.name': 1, comments_count: { $size: '$comments' } } }
    ]).toArray());

    const detailStatement = sql.prepare(`
      SELECT p.post_id, p.title, p.excerpt, u.username, c.name,
             group_concat(DISTINCT t.name) AS tags,
             COUNT(DISTINCT cm.comment_id) AS comments_count
      FROM posts AS p
      JOIN users AS u ON u.user_id = p.author_id
      JOIN categories AS c ON c.category_id = p.category_id
      LEFT JOIN post_tags AS pt ON pt.post_id = p.post_id
      LEFT JOIN tags AS t ON t.tag_id = pt.tag_id
      LEFT JOIN comments AS cm ON cm.post_id = p.post_id
      WHERE p.post_id = ?
      GROUP BY p.post_id, u.username, c.name
    `);
    const detailRelational = await measure(() => detailStatement.all(targetHex));

    // 3. Запис: додати новий коментар до поста.
    const addEmbedded = await measure(() => embeddedPosts.updateOne(
      { _id: target._id },
      {
        $push: {
          comments: {
            comment_id: new ObjectId(),
            parent_comment_id: null,
            author: { user_id: commentAuthor._id, username: commentAuthor.username },
            text: commentText,
            created_at: new Date(),
            status: 'pending',
            likes: 0
          }
        },
        $inc: { 'statistics.comments_count': 1 }
      }
    ));
    const addReferenced = await measure(() => referenceComments.insertOne({
      _id: new ObjectId(),
      post_id: target._id,
      author_id: commentAuthor._id,
      parent_comment_id: null,
      text: commentText,
      status: 'pending',
      created_at: new Date()
    }));
    const addStatement = sql.prepare(
      'INSERT INTO comments (comment_id, post_id, author_id, parent_comment_id, text, status, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)'
    );
    const addRelational = await measure(() => addStatement.run(
      new ObjectId().toHexString(), targetHex, commentAuthor._id.toHexString(),
      commentText, 'pending', new Date().toISOString()
    ));

    // 4. Запис: змінити нікнейм автора, який продубльовано в постах і коментарях.
    let embeddedRenames = 0;
    const renameEmbedded = await measure(async () => {
      const username = `renamed_embedded_${++embeddedRenames}`;
      const posts = await embeddedPosts.updateMany(
        { 'author.user_id': renamedUser.user_id },
        { $set: { 'author.username': username } }
      );
      const comments = await embeddedPosts.updateMany(
        { 'comments.author.user_id': renamedUser.user_id },
        { $set: { 'comments.$[comment].author.username': username } },
        { arrayFilters: [{ 'comment.author.user_id': renamedUser.user_id }] }
      );
      return { affected: posts.modifiedCount + comments.modifiedCount };
    });
    let referenceRenames = 0;
    const renameReferenced = await measure(() => referenceUsers.updateOne(
      { _id: renamedUser.user_id },
      { $set: { username: `renamed_reference_${++referenceRenames}` } }
    ));
    let relationalRenames = 0;
    const renameStatement = sql.prepare('UPDATE users SET username = ? WHERE user_id = ?');
    const renameRelational = await measure(() => renameStatement.run(`renamed_sql_${++relationalRenames}`, renamedHex));

    const headerRead = 'Рядків у результаті';
    const tables = [
      markdownTable('Читання 1: 10 останніх постів з автором і категорією', headerRead, [
        ['MongoDB, вкладені дані', listEmbedded],
        ['MongoDB, посилання та `$lookup`', listReferenced],
        ['SQLite in-memory, `JOIN`', listRelational]
      ]),
      markdownTable('Читання 2: пост з тегами та кількістю коментарів', headerRead, [
        ['MongoDB, вкладені дані (`$size`)', detailEmbedded],
        ['MongoDB, посилання та `$lookup`', detailReferenced],
        ['SQLite in-memory, `JOIN` + `GROUP BY`', detailRelational]
      ]),
      markdownTable('Запис 1: додавання коментаря', 'Змінено записів', [
        ['MongoDB, вкладені дані (`$push`)', addEmbedded],
        ['MongoDB, окрема колекція (`insertOne`)', addReferenced],
        ['SQLite in-memory, `INSERT`', addRelational]
      ]),
      markdownTable('Запис 2: зміна нікнейма автора', 'Змінено документів/рядків', [
        ['MongoDB, вкладені дані (два `updateMany`)', renameEmbedded],
        ['MongoDB, посилання (`updateOne`)', renameReferenced],
        ['SQLite in-memory, `UPDATE`', renameRelational]
      ])
    ];

    const summary = {
      database: DATABASE_NAME,
      dataset: {
        postsInBenchmark: dataset.length,
        commentsInBenchmark: dataset.reduce((sum, post) => sum + post.comments.length, 0),
        users: users.length,
        categories: categories.length
      },
      protocol: `${TRIALS} вимірюваних серій по ${QUERIES_PER_TRIAL} запитів, перша серія прогріває процес`,
      list: { embedded: listEmbedded, referenced: listReferenced, relational: listRelational },
      detail: { embedded: detailEmbedded, referenced: detailReferenced, relational: detailRelational },
      addComment: { embedded: addEmbedded, referenced: addReferenced, relational: addRelational },
      renameAuthor: { embedded: renameEmbedded, referenced: renameReferenced, relational: renameRelational },
      note: 'SQLite працює в пам\'яті процесу Node.js, MongoDB — окремим локальним сервером; це орієнтир, а не контрольоване порівняння MongoDB з PostgreSQL.'
    };

    const markdown = [
      `Набір даних: ${summary.dataset.postsInBenchmark} постів, ${summary.dataset.commentsInBenchmark} коментарів, ${users.length} користувачів, ${categories.length} категорій. ${summary.protocol}.`,
      '',
      ...tables.flatMap(table => [table, ''])
    ].join('\n');
    writeFileSync('benchmark-results.md', markdown, 'utf8');
    console.log(JSON.stringify(summary, null, 2));
    console.log('\n--- Таблиці для звіту (також збережено в benchmark-results.md) ---\n');
    console.log(markdown);
    sql.close();
  } finally {
    try {
      // Навіть після помилки прибираємо лише тимчасові колекції цього бенчмарку.
      for (const name of TEMP_COLLECTIONS) {
        await client.db(DATABASE_NAME).dropCollection(name).catch(() => {});
      }
    } finally {
      await client.close();
    }
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Помилка тесту продуктивності:', error);
    process.exitCode = 1;
  });
}
