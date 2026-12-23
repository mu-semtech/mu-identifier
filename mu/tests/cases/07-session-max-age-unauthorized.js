import assert from 'assert';
import { request, assertStatus, parseCookie } from '../helpers.js';
import { backend } from '../mock-backend.js';

const PAST_TIMESTAMP = '1000';
const FUTURE_TIMESTAMP = String(Math.floor(Date.now() / 1000) + 3600);

describe('Session max age (unauthorized strategy)', () => {
  it('returns 401 when the session max age is exceeded', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    assertStatus(response1, 200);
    const cookie = parseCookie(response1);

    const response2 = await request('/test', { headers: { cookie } });
    assertStatus(response2, 401);
  });

  it('continues to return 401 on repeated requests with the same expired session', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const cookie = parseCookie(response1);

    const response2 = await request('/test', { headers: { cookie } });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    assertStatus(response3, 401);
  });

  it('keeps the revoked session id across repeated requests using the cookie returned by the 401', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const response2 = await request('/test', { headers: { cookie } });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-session-id'], sessionId);
      assert.ok(!req.headers['mu-session-id'], 'mu-session-id must not be sent when unauthorized');
    });
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    hit.verify();
    assertStatus(response3, 401);
  });

  it('keeps the revoked session id across repeated JWT requests using the token returned by the 401', async () => {
    const response1 = await request('/test', {
      headers: {
        'x-test-response-mu-session-delivery-mode': ':jwt-header',
        'x-test-response-mu-session-valid-until': PAST_TIMESTAMP
      }
    });
    assertStatus(response1, 200);
    const token = response1.headers.get('mu-auth-token');
    const sessionId = response1.headers.get('x-received-mu-session-id');
    assert.ok(token, 'expected Mu-Auth-Token in first response');

    const response2 = await request('/test', {
      headers: { authorization: `Bearer ${token}` }
    });
    assertStatus(response2, 401);
    const nextToken = response2.headers.get('mu-auth-token') || token;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-session-id'], sessionId);
      assert.ok(!req.headers['mu-session-id'], 'mu-session-id must not be sent when unauthorized');
    });
    const response3 = await request('/test', {
      headers: { authorization: `Bearer ${nextToken}` }
    });
    hit.verify();
    assertStatus(response3, 401);
  });

  it('sends mu-unauthorized header to the backend on unauthorized request', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const cookie = parseCookie(response1);

    const hit = backend.expect((req) => {
      assert.equal(req.headers['mu-unauthorized'], 'true');
    });
    const response2 = await request('/test', { headers: { cookie } });
    hit.verify();
    assertStatus(response2, 401);
  });

  it('sends revoked-mu-session-id instead of mu-session-id on unauthorized request', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-session-id'], sessionId, 'session id forwarded as revoked');
      assert.ok(!req.headers['mu-session-id'], 'mu-session-id must not be sent when unauthorized');
    });
    await request('/test', { headers: { cookie } });
    hit.verify();
  });

  it('sends revoked-mu-auth-allowed-groups instead of mu-auth-allowed-groups when groups are cached', async () => {
    const groups = '[{"name":"admin","variables":[]}]';
    const response1 = await request('/test', {
      headers: {
        'x-test-response-mu-session-valid-until': PAST_TIMESTAMP,
        'x-test-response-mu-auth-allowed-groups': groups
      }
    });
    const cookie = parseCookie(response1);

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-auth-allowed-groups'], groups);
      assert.ok(!req.headers['mu-auth-allowed-groups'], 'mu-auth-allowed-groups must not be sent when unauthorized');
    });
    await request('/test', { headers: { cookie } });
    hit.verify();
  });

  it('stores backend-supplied allowed groups while the session remains unauthorized', async () => {
    const oldGroups = '[{"name":"admin","variables":[]}]';
    const newGroups = '[{"name":"user","variables":[]}]';
    const response1 = await request('/test', {
      headers: {
        'x-test-response-mu-session-valid-until': PAST_TIMESTAMP,
        'x-test-response-mu-auth-allowed-groups': oldGroups
      }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const response2 = await request('/test', {
      headers: {
        cookie,
        'x-test-response-mu-auth-allowed-groups': newGroups
      }
    });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-session-id'], sessionId);
      assert.equal(req.headers['revoked-mu-auth-allowed-groups'], newGroups);
      assert.ok(!req.headers['mu-auth-allowed-groups'], 'mu-auth-allowed-groups must not be sent when unauthorized');
    });
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    hit.verify();
    assertStatus(response3, 401);
  });

  it('recovers when the backend supplies a new session lifetime', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const response2 = await request('/test', {
      headers: {
        cookie,
        'x-test-response-mu-session-valid-until': FUTURE_TIMESTAMP
      }
    });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['mu-session-id'], sessionId);
      assert.ok(!req.headers['mu-unauthorized'], 'session should no longer be unauthorized');
    });
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    hit.verify();
    assertStatus(response3, 200);
  });

  it('recovers when the backend reinstates the session with a new lifetime', async () => {
    const groups = '[{"name":"admin","variables":[]}]';
    const response1 = await request('/test', {
      headers: {
        'x-test-response-mu-session-valid-until': PAST_TIMESTAMP,
        'x-test-response-mu-auth-allowed-groups': groups
      }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const response2 = await request('/test', {
      headers: {
        cookie,
        'x-test-response-mu-reinstate-session': 'true',
        'x-test-response-mu-session-valid-until': FUTURE_TIMESTAMP
      }
    });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['mu-session-id'], sessionId);
      assert.equal(req.headers['mu-auth-allowed-groups'], groups);
      assert.ok(!req.headers['mu-unauthorized'], 'session should no longer be unauthorized');
    });
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    hit.verify();
    assertStatus(response3, 200);
  });

  it('keeps the session unauthorized when reinstating without a new lifetime', async () => {
    const response1 = await request('/test', {
      headers: { 'x-test-response-mu-session-valid-until': PAST_TIMESTAMP }
    });
    const sessionId = response1.headers.get('x-received-mu-session-id');
    const cookie = parseCookie(response1);

    const response2 = await request('/test', {
      headers: {
        cookie,
        'x-test-response-mu-reinstate-session': 'true'
      }
    });
    assertStatus(response2, 401);
    const nextCookie = parseCookie(response2) || cookie;

    const hit = backend.expect((req) => {
      assert.equal(req.headers['revoked-mu-session-id'], sessionId);
      assert.equal(req.headers['mu-unauthorized'], 'true');
    });
    const response3 = await request('/test', { headers: { cookie: nextCookie } });
    hit.verify();
    assertStatus(response3, 401);
  });

  it('recovers a JWT session when the backend reinstates it with a new lifetime', async () => {
    const groups = '[{"name":"admin","variables":[]}]';
    const response1 = await request('/test', {
      headers: {
        'x-test-response-mu-session-delivery-mode': ':jwt-header',
        'x-test-response-mu-session-valid-until': PAST_TIMESTAMP,
        'x-test-response-mu-auth-allowed-groups': groups
      }
    });
    assertStatus(response1, 200);
    const token = response1.headers.get('mu-auth-token');
    const sessionId = response1.headers.get('x-received-mu-session-id');

    const response2 = await request('/test', {
      headers: {
        authorization: `Bearer ${token}`,
        'x-test-response-mu-reinstate-session': 'true',
        'x-test-response-mu-session-valid-until': FUTURE_TIMESTAMP
      }
    });
    assertStatus(response2, 401);
    const nextToken = response2.headers.get('mu-auth-token');
    assert.ok(nextToken, 'expected Mu-Auth-Token in reinstatement response');

    const hit = backend.expect((req) => {
      assert.equal(req.headers['mu-session-id'], sessionId);
      assert.equal(req.headers['mu-auth-allowed-groups'], groups);
      assert.ok(!req.headers['mu-unauthorized'], 'session should no longer be unauthorized');
    });
    const response3 = await request('/test', {
      headers: { authorization: `Bearer ${nextToken}` }
    });
    hit.verify();
    assertStatus(response3, 200);
  });
});
