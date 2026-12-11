import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { createTestContext, ORIGIN, signUp, type TestContext } from '../helpers/context';

let t: TestContext;
let app: Express;

beforeAll(() => {
  t = createTestContext();
  app = createApp(t.ctx);
});
afterAll(() => t.close());

describe('auth', () => {
  it('signs up, sets an HttpOnly session cookie and returns the user with usage', async () => {
    const agent = request.agent(app);
    const res = await agent
      .post('/auth/signup')
      .set('Origin', ORIGIN)
      .send({ email: '  Mixed.Case@Example.TEST ', password: 'a-long-enough-passphrase', name: 'Ada' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('mixed.case@example.test');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('footnote_session=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');

    const me = await agent.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.name).toBe('Ada');
    expect(me.body.usage).toMatchObject({ documentCount: 0, storageBytes: 0 });
    expect(me.body.usage.limits.maxDocuments).toBeGreaterThan(0);
  });

  it('rejects a duplicate email regardless of case', async () => {
    const { email } = await signUp(app);
    const res = await request(app)
      .post('/auth/signup')
      .set('Origin', ORIGIN)
      .send({ email: email.toUpperCase(), password: 'another-long-passphrase' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('rejects short and common passwords with a field error', async () => {
    const short = await request(app)
      .post('/auth/signup')
      .set('Origin', ORIGIN)
      .send({ email: 'short@example.test', password: 'abc' });
    expect(short.status).toBe(400);
    expect(short.body.error.details.fields.password).toBeTruthy();

    const common = await request(app)
      .post('/auth/signup')
      .set('Origin', ORIGIN)
      .send({ email: 'common@example.test', password: 'password123' });
    expect(common.status).toBe(400);
    expect(common.body.error.message).toMatch(/too common/);
  });

  it('logs in with the right password only, with a generic error message', async () => {
    const { email, password } = await signUp(app);
    const wrong = await request(app)
      .post('/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password: 'nope-nope-nope' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.message).toBe('Incorrect email or password');

    const unknown = await request(app)
      .post('/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'nobody@example.test', password });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe('Incorrect email or password');

    const ok = await request(app).post('/auth/login').set('Origin', ORIGIN).send({ email, password });
    expect(ok.status).toBe(200);
  });

  it('logout revokes the session server-side', async () => {
    const { agent } = await signUp(app);
    expect((await agent.get('/auth/me')).status).toBe(200);
    const cookie = (await agent.post('/auth/logout').set('Origin', ORIGIN)).status;
    expect(cookie).toBe(204);
    expect((await agent.get('/auth/me')).status).toBe(401);
  });

  it('clears the cookie when the session is no longer valid', async () => {
    const res = await request(app).get('/auth/me').set('Cookie', 'footnote_session=not-a-real-token');
    expect(res.status).toBe(401);
    expect(String(res.headers['set-cookie'])).toMatch(/footnote_session=;.*Expires=Thu, 01 Jan 1970/);
  });

  it('blocks state-changing requests from another origin (CSRF)', async () => {
    const { email, password } = await signUp(app);
    const res = await request(app).post('/auth/login').set('Origin', 'https://evil.example').send({ email, password });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('deletes the account after password confirmation', async () => {
    const { agent, email, password } = await signUp(app);
    const bad = await agent.post('/auth/delete-account').set('Origin', ORIGIN).send({ password: 'wrong-password!' });
    expect(bad.status).toBe(400);

    const ok = await agent.post('/auth/delete-account').set('Origin', ORIGIN).send({ password });
    expect(ok.status).toBe(204);
    expect((await agent.get('/auth/me')).status).toBe(401);
    const login = await request(app).post('/auth/login').set('Origin', ORIGIN).send({ email, password });
    expect(login.status).toBe(401);
  });
});
