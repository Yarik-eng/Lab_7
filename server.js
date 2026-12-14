'use strict';

const express = require('express');
const path = require('node:path');
const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { MongoClient, ObjectId } = require('mongodb');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?directConnection=true';
const DATABASE_NAME = process.env.BLOG_DB || 'blog_system_lab7';
const PORT = Number(process.env.PORT || 3000);
const MAX_COMMENTS_PER_POST = 1000;
const SESSION_COOKIE = 'blog_session';
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;
const scryptAsync = promisify(scrypt);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Кеш живе лише в пам'яті цього процесу; TTL обмежує застарівання, а maxEntries — розмір.
function createTtlCache({ ttlMs = 15000, maxEntries = 100 } = {}) {
  const entries = new Map();

  return {
    async get(key, loader) {
      const cached = entries.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
      }

      if (cached) {
        entries.delete(key);
      }

      const value = await loader();
      entries.set(key, { value, expiresAt: Date.now() + ttlMs });

      while (entries.size > maxEntries) {
        entries.delete(entries.keys().next().value);
      }

      return value;
    },
    clear() {
      entries.clear();
    }
  };
}

function slugify(value) {
  const transliteration = {
    а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ye',
    ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'yi', й: 'y', к: 'k', л: 'l',
    м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
    ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ю: 'yu',
    я: 'ya', ь: '', 'ʼ': '', "'": ''
  };

  const result = Array.from(String(value).toLowerCase())
    .map(character => transliteration[character] ?? character)
    .join('')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');

  return result || 'new-post';
}

// Спершу створюємо вузли за ID, потім приєднуємо відповіді — порядок документів неважливий.
function buildCommentTree(comments) {
  const nodes = new Map();
  const roots = [];

  for (const comment of comments || []) {
    nodes.set(String(comment.comment_id), { ...comment, replies: [] });
  }

  for (const comment of comments || []) {
    const node = nodes.get(String(comment.comment_id));
    const parentId = comment.parent_comment_id && String(comment.parent_comment_id);
    const parent = parentId ? nodes.get(parentId) : null;

    if (parent) {
      parent.replies.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortRecursively = entries => {
    entries.sort((left, right) => new Date(left.created_at) - new Date(right.created_at));
    entries.forEach(entry => sortRecursively(entry.replies));
  };

  sortRecursively(roots);
  return roots;
}

function parsePagination(pageValue, pageSizeValue) {
  const parse = (value, fallback, maximum) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0
      ? Math.min(parsed, maximum)
      : fallback;
  };

  const page = parse(pageValue, 1, 100000);
  const pageSize = parse(pageSizeValue, 8, 50);
  return { page, pageSize, skip: (page - 1) * pageSize };
}

function toPublicUser(user) {
  return {
    _id: user._id,
    username: user.username,
    role: user.role,
    profile: {
      full_name: user.profile?.full_name || user.username,
      avatar_url: user.profile?.avatar_url || ''
    }
  };
}

function parseObjectId(value, fieldName = 'id') {
  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    throw new HttpError(400, `Некоректний ідентифікатор: ${fieldName}`);
  }
  return new ObjectId(value);
}

function getSessionToken(req) {
  const cookies = (req.headers.cookie || '').split(';');
  const sessionCookie = cookies.map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(`${SESSION_COOKIE}=`));
  const token = sessionCookie?.slice(SESSION_COOKIE.length + 1);
  return token && /^[a-f0-9]{64}$/i.test(token) ? token : null;
}

function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function verifyPassword(password, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split('$') : [];
  if (parts.length !== 3 || parts[0] !== 'scrypt' ||
      !/^[a-f0-9]{32}$/i.test(parts[1]) || !/^[a-f0-9]{128}$/i.test(parts[2])) {
    return false;
  }

  const expected = Buffer.from(parts[2], 'hex');
  const actual = await scryptAsync(password, parts[1], expected.length);
  return timingSafeEqual(actual, expected);
}

function requireRole(req, ...roles) {
  if (!req.user) {
    throw new HttpError(401, 'Увійдіть у свій обліковий запис');
  }
  if (!roles.includes(req.user.role)) {
    throw new HttpError(403, 'У вашої ролі немає дозволу на цю дію');
  }
}

function requiredText(value, fieldName, { min = 1, max = 5000 } = {}) {
  if (typeof value !== 'string') {
    throw new HttpError(400, `Поле "${fieldName}" має бути текстом`);
  }

  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw new HttpError(400, `Поле "${fieldName}" має містити від ${min} до ${max} символів`);
  }
  return text;
}

function parseTags(value) {
  const tags = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];

  return [...new Set(tags
    .filter(tag => typeof tag === 'string')
    .map(tag => tag.trim().toLowerCase().replace(/^#/, ''))
    .filter(tag => tag.length > 0 && tag.length <= 30))].slice(0, 10);
}

const DEFAULT_LOCATION = [25.3254, 50.7472];

// Координати посту: обидва значення або жодного (тоді пост прив'язується до Луцька).
function parseLocation(longitudeValue, latitudeValue) {
  const isEmpty = value => value === undefined || value === null || value === '';
  if (isEmpty(longitudeValue) && isEmpty(latitudeValue)) {
    return [...DEFAULT_LOCATION];
  }
  if (isEmpty(longitudeValue) || isEmpty(latitudeValue)) {
    throw new HttpError(400, 'Вкажіть і довготу, і широту або залиште обидва поля порожніми');
  }

  const isNumeric = value => typeof value === 'number' || typeof value === 'string';
  const longitude = isNumeric(longitudeValue) ? Number(longitudeValue) : NaN;
  const latitude = isNumeric(latitudeValue) ? Number(latitudeValue) : NaN;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new HttpError(400, 'Довгота має бути від -180 до 180, широта — від -90 до 90');
  }
  return [longitude, latitude];
}

function createBlogApp(db) {
  const app = express();
  const cache = createTtlCache();
  const posts = db.collection('posts');
  const users = db.collection('users');
  const categories = db.collection('categories');
  const notifications = db.collection('notifications');
  const commentReports = db.collection('comment_reports');
  const sessions = db.collection('sessions');

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  const sendPage = filename => (req, res, next) => {
    res.sendFile(path.join(__dirname, filename), error => {
      if (error) next(error);
    });
  };
  app.get(['/', '/index.html'], sendPage('index.html'));
  app.get(['/login', '/login.html'], sendPage('login.html'));
  app.get(['/about', '/about.html'], sendPage('about.html'));

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', database: DATABASE_NAME });
  });

  // Публічна реєстрація ніколи не приймає роль від клієнта: кожен новий акаунт починає як читач.
  app.post('/api/auth/register', async (req, res) => {
    const username = requiredText(req.body.username, 'username', { min: 3, max: 30 }).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) {
      throw new HttpError(400, 'Нікнейм має містити лише латинські літери, цифри, крапку, дефіс або підкреслення');
    }

    const email = requiredText(req.body.email, 'email', { min: 3, max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, 'Вкажіть коректну електронну адресу');
    }
    const fullName = requiredText(req.body.full_name, 'full_name', { min: 2, max: 80 });
    const password = req.body.password;
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
      throw new HttpError(400, 'Пароль має містити від 12 до 256 символів');
    }

    // У базі зберігається лише salted-хеш; пароль не записується у відкритому вигляді.
    const salt = randomBytes(16).toString('hex');
    const passwordHash = await scryptAsync(password, salt, 64);
    const user = {
      username,
      email,
      password_hash: `scrypt$${salt}$${passwordHash.toString('hex')}`,
      role: 'reader',
      profile: { full_name: fullName, avatar_url: '', bio: '' },
      statistics: { posts_count: 0, comments_count: 0 },
      created_at: new Date(),
      last_login: null,
      status: 'active'
    };

    try {
      const result = await users.insertOne(user);
      res.status(201).json(toPublicUser({ ...user, _id: result.insertedId }));
    } catch (error) {
      if (error.code === 11000) {
        throw new HttpError(409, 'Нікнейм або електронна адреса вже використовуються');
      }
      throw error;
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const username = requiredText(req.body.username, 'username', { min: 3, max: 30 }).toLowerCase();
    const password = requiredText(req.body.password, 'password', { min: 1, max: 256 });
    const user = await users.findOne({ username, status: 'active' });
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'Неправильний нікнейм або пароль');
    }

    // Браузер отримує випадковий токен, а база зберігає тільки його хеш.
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
    await sessions.insertOne({
      user_id: user._id,
      token_hash: hashSessionToken(token),
      created_at: new Date(),
      expires_at: expiresAt
    });
    await users.updateOne({ _id: user._id }, { $set: { last_login: new Date() } });
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DURATION_MS / 1000}`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json(toPublicUser(user));
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = getSessionToken(req);
    if (token) {
      await sessions.deleteOne({ token_hash: hashSessionToken(token) });
    }
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.status(204).end();
  });

  // Роль кожного запиту береться із серверної сесії та актуального документа користувача.
  app.use('/api', async (req, res, next) => {
    const token = getSessionToken(req);
    if (!token) {
      return next();
    }

    const session = await sessions.findOne({
      token_hash: hashSessionToken(token),
      expires_at: { $gt: new Date() }
    });
    if (session) {
      req.user = await users.findOne({ _id: session.user_id, status: 'active' });
    }
    next();
  });

  app.get('/api/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(req.user ? toPublicUser(req.user) : null);
  });

  app.get('/api/author-request', (req, res) => {
    requireRole(req, 'reader');
    res.setHeader('Cache-Control', 'no-store');
    res.json(req.user.author_request || null);
  });

  app.post('/api/author-request', async (req, res) => {
    requireRole(req, 'reader');
    const reason = requiredText(req.body.reason, 'reason', { min: 20, max: 1000 });
    const now = new Date();
    // Заявка зберігається в документі користувача; фільтр не дозволяє створити другу pending-заявку.
    const result = await users.updateOne(
      { _id: req.user._id, role: 'reader', status: 'active', 'author_request.status': { $ne: 'pending' } },
      { $set: { author_request: { status: 'pending', reason, created_at: now } } }
    );
    if (result.matchedCount !== 1) {
      throw new HttpError(409, 'У вас уже є активна заявка або роль автора');
    }
    res.status(201).json({ status: 'pending', reason, created_at: now });
  });

  app.get('/api/categories', async (req, res) => {
    const result = await cache.get('categories:all', () => categories.find({})
      .project({ name: 1, slug: 1, description: 1, statistics: 1 })
      .sort({ name: 1 })
      .toArray());
    res.json(result);
  });

  app.get('/api/admin/posts', async (req, res) => {
    requireRole(req, 'admin');
    const result = await posts.find(
      { status: { $in: ['published', 'blocked'] } },
      {
        projection: {
          title: 1,
          excerpt: 1,
          author: 1,
          status: 1,
          moderation: 1,
          published_at: 1
        }
      }
    ).sort({ published_at: -1 }).limit(100).toArray();
    res.json(result);
  });

  app.get('/api/admin/author-requests', async (req, res) => {
    requireRole(req, 'admin');
    const applicants = await users.find(
      { role: 'reader', status: 'active', 'author_request.status': 'pending' },
      { projection: { username: 1, email: 1, 'profile.full_name': 1, author_request: 1 } }
    ).sort({ 'author_request.created_at': 1 }).limit(50).toArray();
    res.json(applicants);
  });

  app.patch('/api/admin/author-requests/:userId', async (req, res) => {
    requireRole(req, 'admin');
    const userId = parseObjectId(req.params.userId, 'userId');
    const decision = req.body.decision;
    if (!['approved', 'rejected'].includes(decision)) {
      throw new HttpError(400, 'Рішення має бути approved або rejected');
    }

    // Рішення та зміна ролі записуються одним атомарним оновленням документа користувача.
    const update = {
      'author_request.status': decision,
      'author_request.resolved_at': new Date(),
      'author_request.resolved_by': req.user._id
    };
    if (decision === 'approved') {
      update.role = 'author';
    }
    const result = await users.updateOne(
      { _id: userId, role: 'reader', status: 'active', 'author_request.status': 'pending' },
      { $set: update }
    );
    if (result.matchedCount !== 1) {
      throw new HttpError(404, 'Активну заявку не знайдено');
    }
    res.json({ user_id: userId, status: decision, role: decision === 'approved' ? 'author' : 'reader' });
  });

  app.get('/api/admin/comment-reports', async (req, res) => {
    requireRole(req, 'admin');
    const result = await commentReports.find({ admin_id: req.user._id })
      .sort({ created_at: -1 })
      .limit(50)
      .toArray();
    res.json(result);
  });

  app.patch('/api/admin/posts/:id/moderation', async (req, res) => {
    requireRole(req, 'admin');
    const id = parseObjectId(req.params.id, 'post');
    const status = req.body.status;
    if (!['blocked', 'published'].includes(status)) {
      throw new HttpError(400, 'Статус модерації має бути blocked або published');
    }
    const reason = status === 'blocked'
      ? requiredText(req.body.reason, 'reason', { min: 5, max: 500 })
      : null;
    const current = await posts.findOne({ _id: id, status: { $in: ['published', 'blocked'] } });
    if (!current) {
      throw new HttpError(404, 'Опублікований пост не знайдено');
    }

    const update = status === 'blocked'
      ? {
          $set: {
            status,
            moderation: { reason, moderated_by: req.user._id, moderated_at: new Date() }
          }
        }
      : { $set: { status }, $unset: { moderation: '' } };
    const updated = await posts.updateOne(
      { _id: id, status: current.status },
      update
    );
    if (updated.matchedCount !== 1) {
      throw new HttpError(409, 'Статус поста вже змінився; оновіть список і повторіть');
    }

    if (current.status !== status) {
      const direction = status === 'blocked' ? -1 : 1;
      const postCounterFilter = direction < 0 ? { 'statistics.posts_count': { $gt: 0 } } : {};
      await users.updateOne(
        { _id: current.author.user_id, ...postCounterFilter },
        { $inc: { 'statistics.posts_count': direction } }
      );
      await categories.updateOne(
        { _id: current.category.category_id, ...postCounterFilter },
        { $inc: { 'statistics.posts_count': direction } }
      );
    }
    cache.clear();
    res.json({ _id: id, status, reason });
  });

  app.get('/api/posts', async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query.page, req.query.pageSize);
    const match = { status: 'published' };
    const queryText = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const tags = parseTags(req.query.tags);

    if (queryText) {
      match.$text = { $search: queryText };
    }
    if (tags.length) {
      match.tags = { $all: tags };
    }
    if (typeof req.query.category === 'string' && req.query.category.trim()) {
      match['category.slug'] = req.query.category.trim().slice(0, 80);
    }
    if (typeof req.query.author === 'string' && req.query.author.trim()) {
      match['author.username'] = req.query.author.trim().slice(0, 30);
    }

    const cacheKey = `posts:${JSON.stringify({ match, page, pageSize })}`;
    const result = await cache.get(cacheKey, async () => {
      const sort = { published_at: -1, _id: -1 };
      // $facet рахує сторінку й total з одного й того самого відфільтрованого набору.
      const pipeline = [
        { $match: match },
        { $sort: sort },
        {
          $facet: {
            items: [
              { $skip: skip },
              { $limit: pageSize },
              {
                $project: {
                  title: 1,
                  slug: 1,
                  excerpt: 1,
                  author: 1,
                  category: 1,
                  tags: 1,
                  featured_image: 1,
                  statistics: 1,
                  created_at: 1,
                  published_at: 1
                }
              }
            ],
            total: [{ $count: 'count' }]
          }
        }
      ];

      const [pageResult] = await posts.aggregate(pipeline).toArray();
      const total = pageResult.total[0]?.count || 0;
      return {
        items: pageResult.items,
        page,
        pageSize,
        total,
        pages: Math.ceil(total / pageSize)
      };
    });

    res.json(result);
  });

  app.get('/api/posts/nearby', async (req, res) => {
    // GeoJSON очікує [довгота, широта], а $maxDistance для 2dsphere задається в метрах.
    const longitude = Number(req.query.longitude);
    const latitude = Number(req.query.latitude);
    const maxDistance = Number(req.query.maxDistance || 50000);

    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(maxDistance) || maxDistance < 1 || maxDistance > 1000000) {
      throw new HttpError(400, 'Передайте коректні координати та радіус у метрах');
    }

    const result = await posts.find({
      status: 'published',
      location: {
        $near: {
          $geometry: { type: 'Point', coordinates: [longitude, latitude] },
          $maxDistance: maxDistance
        }
      }
    }, {
      projection: {
        title: 1,
        slug: 1,
        excerpt: 1,
        location: 1,
        author: 1,
        category: 1,
        tags: 1,
        featured_image: 1,
        statistics: 1,
        published_at: 1
      }
    }).limit(20).toArray();
    res.json(result);
  });

  app.get('/api/posts/:id/history', async (req, res) => {
    const id = parseObjectId(req.params.id, 'post');
    const post = await posts.findOne(
      { _id: id, status: 'published' },
      { projection: { versions: 1, title: 1, version: 1 } }
    );
    if (!post) {
      throw new HttpError(404, 'Пост не знайдено');
    }
    res.json({ currentVersion: post.version || 1, versions: post.versions || [] });
  });

  app.get('/api/posts/:id', async (req, res) => {
    const id = parseObjectId(req.params.id, 'post');
    // Лічильник збільшується атомарно разом із читанням документа.
    const post = await posts.findOneAndUpdate(
      { _id: id, status: 'published' },
      { $inc: { 'statistics.views': 1 } },
      { returnDocument: 'after' }
    );
    if (!post) {
      throw new HttpError(404, 'Пост не знайдено');
    }
    const visibleComments = req.user?.role === 'admin'
      ? post.comments
      : (post.comments || []).filter(comment => comment.status !== 'rejected');
    res.json({ ...post, comments: buildCommentTree(visibleComments) });
  });

  app.post('/api/posts', async (req, res) => {
    requireRole(req, 'author');
    const title = requiredText(req.body.title, 'title', { min: 3, max: 200 });
    const content = requiredText(req.body.content, 'content', { min: 100, max: 50000 });
    const categoryId = parseObjectId(req.body.category_id, 'category_id');
    const coordinates = parseLocation(req.body.longitude, req.body.latitude);
    const author = req.user;
    const category = await categories.findOne({ _id: categoryId });

    if (!category) {
      throw new HttpError(400, 'Категорію не знайдено');
    }

    const now = new Date();
    const slug = `${slugify(title)}-${new ObjectId().toHexString().slice(-6)}`;
    // Короткі дані автора й категорії дублюються в пості, щоб не робити $lookup у стрічці.
    const post = {
      title,
      slug,
      content,
      excerpt: content.slice(0, 180),
      author: {
        user_id: author._id,
        username: author.username,
        avatar_url: author.profile?.avatar_url || ''
      },
      category: { category_id: category._id, name: category.name, slug: category.slug },
      tags: parseTags(req.body.tags),
      featured_image: 'https://picsum.photos/seed/lab7-new-post/800/400',
      status: 'published',
      comments: [],
      reactions: [],
      statistics: { views: 0, likes: 0, dislikes: 0, comments_count: 0 },
      version: 1,
      versions: [],
      location: { type: 'Point', coordinates },
      created_at: now,
      updated_at: now,
      published_at: now
    };

    const result = await posts.insertOne(post);
    await users.updateOne({ _id: author._id }, { $inc: { 'statistics.posts_count': 1 } });
    await categories.updateOne({ _id: categoryId }, { $inc: { 'statistics.posts_count': 1 } });
    cache.clear();
    res.status(201).json({ ...post, _id: result.insertedId });
  });

  app.patch('/api/posts/:id', async (req, res) => {
    requireRole(req, 'author');
    const id = parseObjectId(req.params.id, 'post');
    const authorId = req.user._id;
    const title = requiredText(req.body.title, 'title', { min: 3, max: 200 });
    const content = requiredText(req.body.content, 'content', { min: 100, max: 50000 });
    const current = await posts.findOne({ _id: id, 'author.user_id': authorId, status: 'published' });

    if (!current) {
      throw new HttpError(404, 'Опублікований пост цього автора не знайдено');
    }

    const now = new Date();
    const snapshot = {
      version: current.version || 1,
      title: current.title,
      content: current.content,
      edited_at: now
    };
    // Фільтр за поточною версією працює як optimistic lock і не перезаписує паралельну зміну.
    const updated = await posts.findOneAndUpdate(
      { _id: id, 'author.user_id': authorId, status: 'published', version: current.version || 1 },
      {
        $set: { title, content, excerpt: content.slice(0, 180), updated_at: now },
        $inc: { version: 1 },
        $push: { versions: { $each: [snapshot], $slice: -20 } }
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      throw new HttpError(409, 'Пост змінився паралельно; перечитайте його та повторіть редагування');
    }

    cache.clear();
    res.json(updated);
  });

  app.delete('/api/posts/:id', async (req, res) => {
    requireRole(req, 'author');
    const id = parseObjectId(req.params.id, 'post');
    const authorId = req.user._id;
    const post = await posts.findOne({ _id: id, 'author.user_id': authorId });
    if (!post) {
      throw new HttpError(404, 'Пост не знайдено для вказаного автора');
    }

    const result = await posts.deleteOne({ _id: id, 'author.user_id': authorId });
    if (result.deletedCount !== 1) {
      throw new HttpError(404, 'Пост не знайдено для вказаного автора');
    }
    if (post.status === 'published') {
      await users.updateOne({ _id: post.author.user_id }, { $inc: { 'statistics.posts_count': -1 } });
      await categories.updateOne({ _id: post.category.category_id }, { $inc: { 'statistics.posts_count': -1 } });
    }
    if (post.comments?.length) {
      for (const comment of post.comments) {
        await users.updateOne(
          { _id: comment.author.user_id, 'statistics.comments_count': { $gt: 0 } },
          { $inc: { 'statistics.comments_count': -1 } }
        );
      }
    }
    await notifications.deleteMany({ post_id: id });
    cache.clear();
    res.status(204).end();
  });

  app.post('/api/posts/:id/comments', async (req, res) => {
    requireRole(req, 'reader', 'author');
    const postId = parseObjectId(req.params.id, 'post');
    const authorId = req.user._id;
    const text = requiredText(req.body.text, 'text', { min: 3, max: 1000 });
    const author = req.user;

    let parentId = null;
    if (req.body.parent_comment_id) {
      parentId = parseObjectId(req.body.parent_comment_id, 'parent_comment_id');
    }

    const post = await posts.findOne(
      { _id: postId, status: 'published' },
      { projection: { author: 1, comments: 1 } }
    );
    if (!post) {
      throw new HttpError(404, 'Пост не знайдено');
    }
    if ((post.comments || []).length >= MAX_COMMENTS_PER_POST) {
      throw new HttpError(409, 'Досягнуто демонстраційний ліміт коментарів для посту');
    }
    if (parentId && !(post.comments || []).some(comment => comment.comment_id.equals(parentId))) {
      throw new HttpError(400, 'Батьківський коментар не належить цьому посту');
    }

    const now = new Date();
    const comment = {
      comment_id: new ObjectId(),
      parent_comment_id: parentId,
      author: { user_id: author._id, username: author.username },
      text,
      created_at: now,
      status: 'approved',
      likes: 0
    };
    // Умова в update не дозволяє двом паралельним запитам перевищити ліміт коментарів.
    const result = await posts.updateOne(
      { _id: postId, status: 'published', 'statistics.comments_count': { $lt: MAX_COMMENTS_PER_POST } },
      { $push: { comments: comment }, $inc: { 'statistics.comments_count': 1 } }
    );

    if (result.modifiedCount !== 1) {
      throw new HttpError(409, 'Не вдалося додати коментар; перевірте стан посту та повторіть');
    }

    await users.updateOne({ _id: author._id }, { $inc: { 'statistics.comments_count': 1 } });
    // Автор власного коментаря не отримує сповіщення про себе.
    if (!post.author.user_id.equals(author._id)) {
      await notifications.insertOne({
        user_id: post.author.user_id,
        type: 'new_comment',
        post_id: postId,
        comment_id: comment.comment_id,
        message: `Новий коментар від ${author.username}`,
        read_at: null,
        created_at: now
      });
    }

    cache.clear();
    res.status(201).json({
      ...comment,
      message: 'Коментар опубліковано'
    });
  });

  app.post('/api/posts/:id/comments/:commentId/report', async (req, res) => {
    requireRole(req, 'reader', 'author');
    const postId = parseObjectId(req.params.id, 'post');
    const commentId = parseObjectId(req.params.commentId, 'comment');
    const reason = requiredText(req.body.reason, 'reason', { min: 5, max: 500 });
    const post = await posts.findOne(
      { _id: postId, status: 'published' },
      { projection: { title: 1, comments: 1 } }
    );
    if (!post) {
      throw new HttpError(404, 'Пост не знайдено');
    }

    const comment = (post.comments || []).find(entry => entry.comment_id.equals(commentId));
    if (!comment || comment.status === 'rejected') {
      throw new HttpError(404, 'Опублікований коментар не знайдено');
    }
    if (comment.author.user_id.equals(req.user._id)) {
      throw new HttpError(400, 'Не можна поскаржитися на власний коментар');
    }

    const existingReport = await commentReports.findOne({
      reporter_id: req.user._id,
      post_id: postId,
      comment_id: commentId
    });
    if (existingReport) {
      throw new HttpError(409, 'Ви вже надіслали скаргу на цей коментар');
    }

    const admins = await users.find({ role: 'admin', status: 'active' })
      .project({ _id: 1 })
      .toArray();
    if (!admins.length) {
      throw new HttpError(503, 'Наразі немає активного адміністратора для отримання скарги');
    }

    const now = new Date();
    try {
      await commentReports.insertMany(admins.map(admin => ({
        admin_id: admin._id,
        reporter_id: req.user._id,
        post_id: postId,
        post_title: post.title,
        comment_id: commentId,
        comment_text: comment.text,
        reporter: { user_id: req.user._id, username: req.user.username },
        reason,
        read_at: null,
        created_at: now
      })));
    } catch (error) {
      if (error.code === 11000) {
        throw new HttpError(409, 'Ви вже надіслали скаргу на цей коментар');
      }
      throw error;
    }

    res.status(201).json({ message: 'Скаргу надіслано адміністратору' });
  });

  app.patch('/api/posts/:id/comments/:commentId/moderation', async (req, res) => {
    requireRole(req, 'admin');
    const postId = parseObjectId(req.params.id, 'post');
    const commentId = parseObjectId(req.params.commentId, 'comment');
    const status = req.body.status;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      throw new HttpError(400, 'Статус має бути pending, approved або rejected');
    }

    const result = await posts.updateOne(
      { _id: postId, 'comments.comment_id': commentId },
      { $set: { 'comments.$[comment].status': status } },
      { arrayFilters: [{ 'comment.comment_id': commentId }] }
    );
    if (result.matchedCount !== 1) {
      throw new HttpError(404, 'Коментар не знайдено');
    }
    cache.clear();
    res.json({ comment_id: commentId, status });
  });

  app.post('/api/posts/:id/reactions', async (req, res) => {
    requireRole(req, 'reader', 'author');
    const postId = parseObjectId(req.params.id, 'post');
    const userId = req.user._id;
    const type = req.body.type;
    if (!['like', 'dislike'].includes(type)) {
      throw new HttpError(400, 'Тип реакції має бути like або dislike');
    }

    // Pipeline прибирає попередню реакцію цього користувача й атомарно перераховує обидва лічильники.
    const existing = {
      $filter: {
        input: { $ifNull: ['$reactions', []] },
        as: 'reaction',
        cond: { $ne: ['$$reaction.user_id', userId] }
      }
    };
    const result = await posts.updateOne(
      { _id: postId, status: 'published' },
      [
        {
          $set: {
            reactions: {
              $concatArrays: [existing, [{ $literal: { user_id: userId, type } }]]
            }
          }
        },
        {
          $set: {
            'statistics.likes': {
              $size: {
                $filter: {
                  input: '$reactions',
                  as: 'reaction',
                  cond: { $eq: ['$$reaction.type', 'like'] }
                }
              }
            },
            'statistics.dislikes': {
              $size: {
                $filter: {
                  input: '$reactions',
                  as: 'reaction',
                  cond: { $eq: ['$$reaction.type', 'dislike'] }
                }
              }
            }
          }
        }
      ]
    );

    if (result.matchedCount !== 1) {
      throw new HttpError(404, 'Пост не знайдено');
    }
    cache.clear();
    const updated = await posts.findOne(
      { _id: postId },
      { projection: { 'statistics.likes': 1, 'statistics.dislikes': 1 } }
    );
    res.json(updated.statistics);
  });

  app.get('/api/notifications', async (req, res) => {
    requireRole(req, 'author');
    const result = await notifications.find({ user_id: req.user._id })
      .sort({ created_at: -1 })
      .limit(30)
      .toArray();
    res.json(result);
  });

  app.patch('/api/notifications/:id/read', async (req, res) => {
    requireRole(req, 'author');
    const id = parseObjectId(req.params.id, 'notification');
    const result = await notifications.updateOne(
      { _id: id, user_id: req.user._id },
      { $set: { read_at: new Date() } }
    );
    if (result.matchedCount !== 1) {
      throw new HttpError(404, 'Сповіщення не знайдено');
    }
    res.json({ id, read: true });
  });

  app.patch('/api/admin/comment-reports/:id/read', async (req, res) => {
    requireRole(req, 'admin');
    const id = parseObjectId(req.params.id, 'comment report');
    const result = await commentReports.updateOne(
      { _id: id, admin_id: req.user._id },
      { $set: { read_at: new Date() } }
    );
    if (result.matchedCount !== 1) {
      throw new HttpError(404, 'Скаргу не знайдено');
    }
    res.json({ id, read: true });
  });

  app.get('/api/analytics', async (req, res) => {
    const result = await cache.get('analytics:v1', async () => {
      // Гілки $facet незалежно будують підсумок, топ авторів, категорії та помісячний розподіл.
      const [data] = await posts.aggregate([
        { $match: { status: 'published' } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  posts: { $sum: 1 },
                  views: { $sum: '$statistics.views' },
                  likes: { $sum: '$statistics.likes' },
                  comments: { $sum: '$statistics.comments_count' },
                  avg_comments_per_post: { $avg: '$statistics.comments_count' }
                }
              },
              {
                $project: {
                  _id: 0,
                  posts: 1,
                  views: 1,
                  likes: 1,
                  comments: 1,
                  avg_comments_per_post: { $round: ['$avg_comments_per_post', 2] }
                }
              }
            ],
            authors: [
              {
                $group: {
                  _id: '$author.username',
                  posts: { $sum: 1 },
                  views: { $sum: '$statistics.views' }
                }
              },
              { $sort: { posts: -1, _id: 1 } },
              { $limit: 10 },
              { $project: { _id: 0, username: '$_id', posts: 1, views: 1 } }
            ],
            categories: [
              {
                $group: {
                  _id: '$category.name',
                  posts: { $sum: 1 }
                }
              },
              { $sort: { posts: -1, _id: 1 } },
              { $project: { _id: 0, name: '$_id', posts: 1 } }
            ],
            monthly: [
              {
                $group: {
                  _id: {
                    $dateToString: { format: '%Y-%m', date: '$published_at' }
                  },
                  posts: { $sum: 1 }
                }
              },
              { $sort: { _id: 1 } },
              { $project: { _id: 0, month: '$_id', posts: 1 } }
            ]
          }
        }
      ]).toArray();

      return {
        totals: data.totals[0] || {
          posts: 0,
          views: 0,
          likes: 0,
          comments: 0,
          avg_comments_per_post: 0
        },
        topAuthors: data.authors,
        categories: data.categories,
        monthly: data.monthly
      };
    });
    res.json(result);
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint не знайдено' });
  });

  // Перетворюємо очікувані помилки API на зрозумілий статус, а несподівані записуємо в лог.
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      return next(error);
    }
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) {
      console.error(error);
    }
    const message = error instanceof HttpError
      ? error.message
      : 'Внутрішня помилка сервера';
    res.status(status).json({ error: message });
  });

  return app;
}

async function ensureIndexes(db) {
  // Складені індекси відповідають фільтрам і сортуванню основних маршрутів списку.
  await db.collection('users').createIndexes([
    { key: { username: 1 }, name: 'users_username_unique', unique: true },
    { key: { email: 1 }, name: 'users_email_unique', unique: true },
    { key: { role: 1, status: 1 }, name: 'users_role_status' },
    { key: { 'author_request.status': 1, 'author_request.created_at': 1 }, name: 'users_author_request_status_date' }
  ]);
  await db.collection('categories').createIndexes([
    { key: { slug: 1 }, name: 'categories_slug_unique', unique: true },
    { key: { name: 1 }, name: 'categories_name_unique', unique: true }
  ]);
  await db.collection('posts').createIndexes([
    { key: { slug: 1 }, name: 'posts_slug_unique', unique: true },
    { key: { 'author.user_id': 1, status: 1, published_at: -1 }, name: 'posts_author_status_date' },
    { key: { 'category.slug': 1, status: 1, published_at: -1 }, name: 'posts_category_status_date' },
    { key: { status: 1, published_at: -1, _id: -1 }, name: 'posts_status_date' },
    { key: { tags: 1 }, name: 'posts_tags' },
    { key: { title: 'text', content: 'text', excerpt: 'text' }, name: 'posts_text_search', default_language: 'none' },
    { key: { location: '2dsphere' }, name: 'posts_location_2dsphere' }
  ]);
  await db.collection('notifications').createIndexes([
    { key: { user_id: 1, created_at: -1 }, name: 'notifications_user_date' },
    { key: { user_id: 1, read_at: 1 }, name: 'notifications_user_read' },
    { key: { user_id: 1, type: 1, created_at: -1 }, name: 'notifications_user_type_date' }
  ]);
  await db.collection('comment_reports').createIndexes([
    {
      key: { admin_id: 1, reporter_id: 1, post_id: 1, comment_id: 1 },
      name: 'comment_reports_admin_reporter_comment_unique',
      unique: true
    },
    { key: { admin_id: 1, created_at: -1 }, name: 'comment_reports_admin_date' }
  ]);
  await db.collection('sessions').createIndexes([
    { key: { token_hash: 1 }, name: 'sessions_token_hash_unique', unique: true },
    { key: { expires_at: 1 }, name: 'sessions_expiration_ttl', expireAfterSeconds: 0 }
  ]);
}

async function startServer() {
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(DATABASE_NAME);
  await ensureIndexes(db);

  const app = createBlogApp(db);
  // Loopback-адреса залишає навчальний сервер доступним лише з цього комп'ютера.
  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`Блог запущено: http://127.0.0.1:${PORT}`);
    console.log(`MongoDB database: ${DATABASE_NAME}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await client.close();
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) {
  startServer().catch(error => {
    console.error('Не вдалося запустити застосунок:', error);
    process.exitCode = 1;
  });
}

module.exports = {
  buildCommentTree,
  createBlogApp,
  createTtlCache,
  ensureIndexes,
  parseLocation,
  parsePagination,
  slugify,
  toPublicUser
};
