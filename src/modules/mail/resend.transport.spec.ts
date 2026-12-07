import { ResendTransport } from './resend.transport';

// Only the network and the clock are faked, so these run through the real SDK
// and would catch an upgrade that changes how it reports errors.
jest.mock('timers/promises', () => ({
  setTimeout: jest.fn().mockResolvedValue(undefined),
}));

describe('ResendTransport', () => {
  const message = {
    from: 'WebLaud <noreply@weblaud.com>',
    to: 'client@example.com',
    subject: 'Hello',
    html: '<p>Hi</p>',
    replyTo: 'hr@example.com',
  };

  let fetchMock: jest.SpiedFunction<typeof fetch>;

  const reply = (status: number, body: object) =>
    new Response(JSON.stringify(body), { status });
  const failure = (statusCode: number, name: string) =>
    reply(statusCode, { statusCode, name, message: `${name} happened` });

  const request = (call: number) => {
    const [url, init] = fetchMock.mock.calls[call];
    return {
      url,
      headers: new Headers(init?.headers),
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
    };
  };

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('posts the message to Resend and returns its id', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { id: 'email_1' }));

    await expect(
      new ResendTransport('re_test').sendMail(message),
    ).resolves.toEqual({ messageId: 'email_1' });

    const { url, headers, body } = request(0);
    expect(url).toBe('https://api.resend.com/emails');
    expect(headers.get('authorization')).toBe('Bearer re_test');
    expect(body).toMatchObject({
      from: message.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      reply_to: message.replyTo,
    });
  });

  it.each([
    [403, 'validation_error'],
    [429, 'daily_quota_exceeded'],
  ])('rejects without retrying on %i %s', async (status, name) => {
    fetchMock.mockResolvedValue(failure(status, name));

    await expect(
      new ResendTransport('re_test').sendMail(message),
    ).rejects.toThrow(name);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a rate limit and a dropped connection under one idempotency key', async () => {
    fetchMock
      .mockResolvedValueOnce(failure(429, 'rate_limit_exceeded'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(200, { id: 'email_2' }));

    await expect(
      new ResendTransport('re_test').sendMail(message),
    ).resolves.toEqual({ messageId: 'email_2' });

    const keys = [0, 1, 2].map((i) =>
      request(i).headers.get('idempotency-key'),
    );
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it('rejects once retries run out', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(failure(500, 'internal_server_error')),
    );

    await expect(
      new ResendTransport('re_test').sendMail(message),
    ).rejects.toThrow('internal_server_error');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
