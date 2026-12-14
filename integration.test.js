'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient, ObjectId } = require('mongodb');
const { createBlogApp } = require('./server');
const { seedDatabase } = require('./seed');

const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?directConnection=true';

test('REST API supports search, moderation, reactions, versioning, geosearch and analytics', async () => {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5000 });
  // Унікальна тимчасова БД ізолює тест від локальних даних користувача.
  const databaseName = `lab07_api_test_${process.pid}`;
  let server;
  let connected = false;

  try {
    await client.connect();
    connected = true;
    const db = client.db(databaseName);
    await seedDatabase(db);

    const seededPosts = await db.collection('posts')
      .find({ seed_key: { $regex: '^lab-07:post:' } })
      .toArray();
    const seededUsers = await db.collection('users')
      .find({ seed_key: { $regex: '^lab-07:user:' } })
      .toArray();
    const seededCategories = await db.collection('categories')
      .countDocuments({ seed_key: { $regex: '^lab-07:category:' } });
    assert.equal(seededUsers.length, 20);
    assert.equal(seededCategories, 10);
    assert.equal(seededPosts.length, 50);
    assert.equal(new Set(seededPosts.map(post => post.title)).size, 50);
    assert.ok(seededPosts.every(post => !/кейс\s+\d+/i.test(post.title)));
    assert.ok(seededUsers.every(user => user.profile.full_name && !/^blog_user_/.test(user.username)));
    assert.ok(seededPosts.every(post =>
      post.content.length >= 100 &&
      post.comments.every(comment => comment.seed_key && !/^blog_user_/.test(comment.author.username))
    ));
    assert.equal(seededPosts.reduce((total, post) => total + post.comments.length, 0), 300);

    // Повторний seed має замінити демовміст, але зберегти користувацьку активність і історію.
    const preservedPost = seededPosts[0];
    const reader = await db.collection('users').findOne({ username: 'reader' });
    const userCommentId = new ObjectId();
    await db.collection('posts').updateOne({ _id: preservedPost._id }, {
      $push: {
        comments: {
          comment_id: userCommentId,
          parent_comment_id: null,
          author: { user_id: reader._id, username: reader.username },
          text: 'Коментар користувача для перевірки збереження.',
          created_at: new Date(),
          status: 'approved',
          likes: 0
        },
        reactions: { user_id: reader._id, type: 'like' },
        versions: { version: 1, title: 'Попередня версія користувача' }
      },
      $set: { version: 2, 'statistics.views': 1777 }
    });
    await seedDatabase(db);
    const refreshedPost = await db.collection('posts').findOne({ _id: preservedPost._id });
    assert.ok(refreshedPost.comments.some(comment => comment.comment_id.equals(userCommentId)));
    assert.ok(refreshedPost.reactions.some(reaction => reaction.user_id.equals(reader._id)));
    assert.equal(refreshedPost.version, 2);
    assert.equal(refreshedPost.versions[0].title, 'Попередня версія користувача');
    assert.equal(refreshedPost.statistics.views, 1777);

    server = createBlogApp(db).listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const request = async (url, options) => {
      const response = await fetch(`${baseUrl}${url}`, {
        ...options,
        headers: {
          ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
          ...options?.headers
        }
      });
      const body = response.status === 204 ? null : await response.json();
      return { response, body };
    };
    const login = async (username, password = process.env.LAB_DEMO_PASSWORD || 'Lab7-demo-pass!') => {
      const result = await request('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      assert.equal(result.response.status, 200);
      assert.equal(result.body.username, username);
      const cookie = result.response.headers.get('set-cookie')?.match(/blog_session=([^;]+)/)?.[1];
      assert.ok(cookie);
      return `blog_session=${cookie}`;
    };
    const authenticatedRequest = (cookie, url, options = {}) => request(url, {
      ...options,
      headers: { ...options.headers, Cookie: cookie }
    });

    const health = await request('/api/health');
    assert.equal(health.body.status, 'ok');

    const authorCookie = await login('gerik');
    const readerCookie = await login('reader');
    const adminCookie = await login('admin');
    const registrationUsername = `lab_user_${process.pid}`;
    const registrationPassword = 'Test-registration-pass-123!';
    const weakPasswordRegistration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Тестовий Новий',
        username: registrationUsername,
        email: `${registrationUsername}@example.test`,
        password: 'short'
      })
    });
    assert.equal(weakPasswordRegistration.response.status, 400);
    const registration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Тестовий Новий',
        username: registrationUsername,
        email: `${registrationUsername}@example.test`,
        password: registrationPassword,
        role: 'admin'
      })
    });
    assert.equal(registration.response.status, 201);
    assert.equal(registration.body.role, 'reader');
    const duplicateRegistration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Інший Користувач',
        username: registrationUsername,
        email: `another_${registrationUsername}@example.test`,
        password: registrationPassword
      })
    });
    assert.equal(duplicateRegistration.response.status, 409);

    const registeredCookie = await login(registrationUsername, registrationPassword);
    const noApplication = await authenticatedRequest(registeredCookie, '/api/author-request');
    assert.equal(noApplication.body, null);
    const applicationReason = 'Планую писати про Node.js та практичні рішення для веброзробки.';
    const application = await authenticatedRequest(registeredCookie, '/api/author-request', {
      method: 'POST',
      body: JSON.stringify({ reason: applicationReason })
    });
    assert.equal(application.response.status, 201);
    assert.equal(application.body.status, 'pending');
    const duplicateApplication = await authenticatedRequest(registeredCookie, '/api/author-request', {
      method: 'POST',
      body: JSON.stringify({ reason: applicationReason })
    });
    assert.equal(duplicateApplication.response.status, 409);
    const readerCannotReviewApplications = await authenticatedRequest(registeredCookie, '/api/admin/author-requests');
    assert.equal(readerCannotReviewApplications.response.status, 403);
    const readerCannotApproveApplication = await authenticatedRequest(registeredCookie,
      `/api/admin/author-requests/${registration.body._id}`,
      { method: 'PATCH', body: JSON.stringify({ decision: 'approved' }) }
    );
    assert.equal(readerCannotApproveApplication.response.status, 403);
    const applications = await authenticatedRequest(adminCookie, '/api/admin/author-requests');
    assert.ok(applications.body.some(applicant =>
      applicant._id === registration.body._id &&
      applicant.author_request.reason === applicationReason
    ));
    const approvedApplication = await authenticatedRequest(adminCookie,
      `/api/admin/author-requests/${registration.body._id}`,
      { method: 'PATCH', body: JSON.stringify({ decision: 'approved' }) }
    );
    assert.equal(approvedApplication.body.role, 'author');
    const promotedUser = await authenticatedRequest(registeredCookie, '/api/auth/me');
    assert.equal(promotedUser.body.role, 'author');
    const authorCannotRequestPromotion = await authenticatedRequest(registeredCookie, '/api/author-request', {
      method: 'POST',
      body: JSON.stringify({ reason: applicationReason })
    });
    assert.equal(authorCannotRequestPromotion.response.status, 403);
    const categoryForNewAuthor = await db.collection('categories').findOne({});
    const authorPost = await authenticatedRequest(registeredCookie, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Публікація нового автора',
        content: 'Цей тест перевіряє, що користувач після схвалення заявки може створити власну публікацію через захищений API.',
        category_id: categoryForNewAuthor._id.toHexString()
      })
    });
    assert.equal(authorPost.response.status, 201);
    assert.equal(authorPost.body.author.username, registrationUsername);
    const removeAuthorPost = await authenticatedRequest(registeredCookie,
      `/api/posts/${authorPost.body._id}`,
      { method: 'DELETE' }
    );
    assert.equal(removeAuthorPost.response.status, 204);

    const rejectedUsername = `lab_reject_${process.pid}`;
    const rejectedRegistration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'Кандидат На Автора',
        username: rejectedUsername,
        email: `${rejectedUsername}@example.test`,
        password: registrationPassword
      })
    });
    assert.equal(rejectedRegistration.response.status, 201);
    const rejectedCookie = await login(rejectedUsername, registrationPassword);
    const rejectedApplication = await authenticatedRequest(rejectedCookie, '/api/author-request', {
      method: 'POST',
      body: JSON.stringify({ reason: 'Хочу ділитися досвідом із тестування програм.' })
    });
    assert.equal(rejectedApplication.response.status, 201);
    const rejectedDecision = await authenticatedRequest(adminCookie,
      `/api/admin/author-requests/${rejectedRegistration.body._id}`,
      { method: 'PATCH', body: JSON.stringify({ decision: 'rejected' }) }
    );
    assert.equal(rejectedDecision.body.role, 'reader');
    assert.equal((await authenticatedRequest(rejectedCookie, '/api/author-request')).body.status, 'rejected');
    const resubmittedApplication = await authenticatedRequest(rejectedCookie, '/api/author-request', {
      method: 'POST',
      body: JSON.stringify({ reason: 'Після доопрацювання хочу повторно подати заявку автора.' })
    });
    assert.equal(resubmittedApplication.response.status, 201);

    const invalidLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'gerik', password: 'wrong-password' })
    });
    assert.equal(invalidLogin.response.status, 401);
    const unauthorizedCreate = await request('/api/posts', { method: 'POST', body: '{}' });
    assert.equal(unauthorizedCreate.response.status, 401);
    const forbiddenCreate = await authenticatedRequest(readerCookie, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({ title: 'Неавторизована дія' })
    });
    assert.equal(forbiddenCreate.response.status, 403);

    const page = await request('/api/posts?page=1&pageSize=8');
    assert.equal(page.body.total, 50);
    assert.equal(page.body.items.length, 8);

    const tags = await request('/api/posts?tags=mongodb%2Cnosql');
    assert.ok(tags.body.total > 0);

    const categoryFilter = await db.collection('categories').findOne({});
    const byCategory = await request(`/api/posts?category=${encodeURIComponent(categoryFilter.slug)}`);
    assert.equal(byCategory.body.total, 5);

    const search = await request('/api/posts?q=%D1%96%D0%BD%D0%B4%D0%B5%D0%BA%D1%81');
    assert.equal(search.body.total, 5);

    const nearby = await request('/api/posts/nearby?longitude=25.3254&latitude=50.7472&maxDistance=30000');
    assert.ok(nearby.body.length > 0);
    assert.ok(nearby.body[0].author.username);
    assert.ok(Array.isArray(nearby.body[0].tags));

    const category = await db.collection('categories').findOne({});
    const badCoordinates = await authenticatedRequest(authorCookie, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({ title: 'Некоректні координати', content: 'x'.repeat(120), category_id: category._id.toHexString(), longitude: 200, latitude: 10 })
    });
    assert.equal(badCoordinates.response.status, 400);
    const halfCoordinates = await authenticatedRequest(authorCookie, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({ title: 'Неповні координати', content: 'x'.repeat(120), category_id: category._id.toHexString(), longitude: 24.0297 })
    });
    assert.equal(halfCoordinates.response.status, 400);

    const created = await authenticatedRequest(authorCookie, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        longitude: 24.0297,
        latitude: 49.8397,
        title: 'Інтеграційний тест API блогу',
        content: 'Це достатньо довгий текст для перевірки створення публікації у тестовій базі даних. Він описує основний зміст статті, навчальну мету та практичний результат роботи вебзастосунку.',
        category_id: category._id.toHexString(),
        tags: ['api', 'test']
      })
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.author.username, 'gerik');
    assert.deepEqual(created.body.location.coordinates, [24.0297, 49.8397]);
    const postId = created.body._id;

    const nearLviv = await request('/api/posts/nearby?longitude=24.0297&latitude=49.8397&maxDistance=1000');
    assert.ok(nearLviv.body.some(item => item._id === postId));
    const nearLutsk = await request('/api/posts/nearby?longitude=25.3254&latitude=50.7472&maxDistance=1000');
    assert.ok(!nearLutsk.body.some(item => item._id === postId));

    const otherAuthorCookie = await login('andrii_melnyk');
    const foreignEdit = await authenticatedRequest(otherAuthorCookie, `/api/posts/${postId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Чужа правка', content: 'y'.repeat(120) })
    });
    assert.equal(foreignEdit.response.status, 404);

    const edited = await authenticatedRequest(authorCookie, `/api/posts/${postId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title: 'Оновлений інтеграційний тест API',
        content: 'Оновлений текст статті залишається достатньо довгим для схеми бази даних і демонструє, що попередній стан документа зберігається в історії версій.'
      })
    });
    assert.equal(edited.body.version, 2);
    const history = await request(`/api/posts/${postId}/history`);
    assert.equal(history.body.versions.length, 1);
    assert.equal(history.body.versions[0].version, 1);

    const anonymousReport = await request(`/api/posts/${postId}/comments/${postId}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Перевірка доступу' })
    });
    assert.equal(anonymousReport.response.status, 401);

    const comment = await authenticatedRequest(readerCookie, `/api/posts/${postId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        text: 'Тестовий коментар одразу публікується.'
      })
    });
    assert.equal(comment.response.status, 201);
    assert.equal(comment.body.status, 'approved');
    assert.equal(comment.body.message, 'Коментар опубліковано');
    const readerCannotModerate = await authenticatedRequest(readerCookie,
      `/api/posts/${postId}/comments/${comment.body.comment_id}/moderation`,
      { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }
    );
    assert.equal(readerCannotModerate.response.status, 403);

    const selfReport = await authenticatedRequest(readerCookie,
      `/api/posts/${postId}/comments/${comment.body.comment_id}/report`,
      { method: 'POST', body: JSON.stringify({ reason: 'Перевірка власного коментаря.' }) }
    );
    assert.equal(selfReport.response.status, 400);
    const report = await authenticatedRequest(authorCookie,
      `/api/posts/${postId}/comments/${comment.body.comment_id}/report`,
      { method: 'POST', body: JSON.stringify({ reason: 'Образливе формулювання у коментарі.' }) }
    );
    assert.equal(report.response.status, 201);
    const duplicateReport = await authenticatedRequest(authorCookie,
      `/api/posts/${postId}/comments/${comment.body.comment_id}/report`,
      { method: 'POST', body: JSON.stringify({ reason: 'Повторна скарга на коментар.' }) }
    );
    assert.equal(duplicateReport.response.status, 409);
    const readerCannotViewReports = await authenticatedRequest(readerCookie, '/api/admin/comment-reports');
    assert.equal(readerCannotViewReports.response.status, 403);
    const reports = await authenticatedRequest(adminCookie, '/api/admin/comment-reports');
    const commentReport = reports.body.find(item => item.comment_id === comment.body.comment_id);
    assert.ok(commentReport);
    assert.equal(commentReport.reason, 'Образливе формулювання у коментарі.');
    assert.equal(commentReport.reporter.username, 'gerik');

    const reply = await authenticatedRequest(authorCookie, `/api/posts/${postId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        parent_comment_id: comment.body.comment_id,
        text: 'Відповідь до батьківського коментаря.'
      })
    });
    assert.equal(reply.body.status, 'approved');

    const detail = await request(`/api/posts/${postId}`);
    assert.equal(detail.body.statistics.views, 1);
    const parentComment = detail.body.comments.find(entry => entry.comment_id === comment.body.comment_id);
    assert.equal(parentComment.replies[0].comment_id, reply.body.comment_id);

    const hideReportedComment = await authenticatedRequest(adminCookie,
      `/api/posts/${postId}/comments/${comment.body.comment_id}/moderation`,
      { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) }
    );
    assert.equal(hideReportedComment.body.status, 'rejected');
    const hiddenReportedComment = await request(`/api/posts/${postId}`);
    assert.ok(!hiddenReportedComment.body.comments.some(entry => entry.comment_id === comment.body.comment_id));
    const reportNotification = await authenticatedRequest(adminCookie,
      `/api/admin/comment-reports/${commentReport._id}/read`,
      { method: 'PATCH' }
    );
    assert.equal(reportNotification.body.read, true);

    const reacted = await authenticatedRequest(readerCookie, `/api/posts/${postId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ type: 'like' })
    });
    assert.equal(reacted.body.likes, 1);
    assert.equal(reacted.body.dislikes, 0);

    const notifications = await authenticatedRequest(authorCookie, '/api/notifications');
    const notification = notifications.body.find(item => item.post_id === postId);
    assert.ok(notification);
    const markedRead = await authenticatedRequest(authorCookie, `/api/notifications/${notification._id}/read`, {
      method: 'PATCH'
    });
    assert.equal(markedRead.body.read, true);

    const analytics = await request('/api/analytics');
    assert.ok(analytics.body.totals.posts >= 50);
    assert.ok(analytics.body.categories.length > 0);
    assert.ok(analytics.body.topAuthors.length <= 10);
    assert.equal(
      analytics.body.totals.avg_comments_per_post,
      Math.round((analytics.body.totals.comments / analytics.body.totals.posts) * 100) / 100
    );

    const authorCannotModerate = await authenticatedRequest(authorCookie,
      `/api/admin/posts/${postId}/moderation`,
      { method: 'PATCH', body: JSON.stringify({ status: 'blocked', reason: 'Порушення правил тестування' }) }
    );
    assert.equal(authorCannotModerate.response.status, 403);
    const missingReason = await authenticatedRequest(adminCookie, `/api/admin/posts/${postId}/moderation`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'blocked', reason: 'не' })
    });
    assert.equal(missingReason.response.status, 400);
    const blocked = await authenticatedRequest(adminCookie, `/api/admin/posts/${postId}/moderation`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'blocked', reason: 'Порушення правил тестування' })
    });
    assert.equal(blocked.body.status, 'blocked');
    const editBlocked = await authenticatedRequest(authorCookie, `/api/posts/${postId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Правка заблокованого', content: 'z'.repeat(120) })
    });
    assert.equal(editBlocked.response.status, 404);
    const hiddenFromPublic = await request(`/api/posts/${postId}`);
    assert.equal(hiddenFromPublic.response.status, 404);
    const publicAfterBlock = await request('/api/posts?page=1&pageSize=8');
    assert.equal(publicAfterBlock.body.total, 50);
    const adminPosts = await authenticatedRequest(adminCookie, '/api/admin/posts');
    assert.ok(adminPosts.body.some(post =>
      post._id === postId && post.moderation.reason === 'Порушення правил тестування'
    ));
    const unblocked = await authenticatedRequest(adminCookie, `/api/admin/posts/${postId}/moderation`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'published' })
    });
    assert.equal(unblocked.body.status, 'published');
    assert.equal((await request(`/api/posts/${postId}`)).response.status, 200);

    const removed = await authenticatedRequest(authorCookie, `/api/posts/${postId}`, { method: 'DELETE' });
    assert.equal(removed.response.status, 204);
    const logout = await authenticatedRequest(readerCookie, '/api/auth/logout', { method: 'POST' });
    assert.equal(logout.response.status, 204);
    const loggedOut = await authenticatedRequest(readerCookie, '/api/auth/me');
    assert.equal(loggedOut.body, null);
  } finally {
    if (server) {
      await new Promise(resolve => server.close(resolve));
    }
    if (connected) {
      await client.db(databaseName).dropDatabase();
    }
    await client.close();
  }
});
