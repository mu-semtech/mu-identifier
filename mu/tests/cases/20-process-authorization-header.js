import assert from 'assert';
import { request, assertStatus, assertHeaderEquals, assertNoHeader, parseCookie } from '../helpers.js';
import { backend } from '../mock-backend.js';

describe('PROCESS_AUTHORIZATION_HEADER=false', () => {
  it('does not treat an invalid Bearer token as a JWT', async () => {
    const response = await request('/test', {
      headers: { authorization: 'Bearer bad-token' }
    });
    assertStatus(response, 200);
  });

  it('forwards the Authorization header to the backend unchanged', async () => {
    const hit = backend.expect((req) => {
      assert.equal(req.headers.authorization, 'Bearer legacy-token');
    });
    const response = await request('/test', {
      headers: { authorization: 'Bearer legacy-token' }
    });
    assertStatus(response, 200);
    hit.verify();
  });

  it('does not return a Mu-Auth-Token when the backend requests jwt-header delivery', async () => {
    const response = await request('/test', {
      headers: { 'x-test-response-mu-session-delivery-mode': ':jwt-header' }
    });
    assertStatus(response, 200);
    assertNoHeader(response, 'mu-auth-token');
    assert.ok(parseCookie(response), 'expected a session cookie instead');
  });

  it('returns a normal response when the backend requests jwt-body delivery', async () => {
    const response = await request('/test', {
      headers: { 'x-test-response-mu-session-delivery-mode': ':jwt-body' }
    });
    assertStatus(response, 200);
    assert.notEqual(response.headers.get('content-type'), 'application/jwt');
    const body = await response.text();
    assert.equal(body.split('.').length === 3, false, 'expected a normal response body, not a JWT');
    assert.ok(parseCookie(response), 'expected a session cookie instead');
  });

  it('still reads the session cookie when an Authorization header is present', async () => {
    const cookieResponse = await request('/test');
    assertStatus(cookieResponse, 200);
    const cookie = parseCookie(cookieResponse);
    const sessionId = cookieResponse.headers.get('x-received-mu-session-id');
    assert.ok(cookie, 'expected a session cookie from first request');

    const response = await request('/test', {
      headers: {
        cookie,
        authorization: 'Bearer legacy-token'
      }
    });
    assertStatus(response, 200);
    assertHeaderEquals(response, 'x-received-mu-session-id', sessionId);
  });
});
