import { describe, expect, it, vi } from 'vitest';
import { requestSignOut, SIGN_OUT_FAILED } from './sign-out';

const respond = (status: number) => vi.fn<typeof fetch>(async () => new Response('{}', { status }));

describe('requestSignOut', () => {
  it('posts to the sign-out route and succeeds on a 2xx answer', async () => {
    const fetchImpl = respond(201);
    expect(await requestSignOut(fetchImpl)).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledWith('/api/v1/auth/sign-out', { method: 'POST' });
  });

  it('reports a refusal instead of pretending the session ended', async () => {
    expect(await requestSignOut(respond(403))).toEqual({ ok: false, message: SIGN_OUT_FAILED });
    expect(await requestSignOut(respond(500))).toEqual({ ok: false, message: SIGN_OUT_FAILED });
  });

  it('reports a network failure', async () => {
    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await requestSignOut(offline)).toEqual({ ok: false, message: SIGN_OUT_FAILED });
  });
});
