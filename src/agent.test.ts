import { AddressInfo, createServer } from 'net';
import { WebSocketServer } from 'ws';
import { captureException, flush, init, shutdown } from './index';
import { scrub } from './scrub';
import { BackendConnection } from './transport/backend-connection';

test('secrets do not leave the process', () => {
  const out = JSON.stringify(scrub({
    password: 'hunter2hunter2',
    captured: { name: 'api_key', type: 'string', value: 'abcdefgh12345678' },
    nested: [{ url: 'postgres://app:s3cretpw@db/x' }, 'Authorization: Bearer abcdef0123456789'],
    order: 42,
    empty: null,
    big: 10n,
  }));
  for (const secret of ['hunter2hunter2', 'abcdefgh12345678', 's3cretpw', 'abcdef0123456789']) {
    expect(out).not.toContain(secret);
  }
  const back = JSON.parse(out);
  expect(back.order).toBe(42);
  expect(back.empty).toBeNull();
  const loop: Record<string, unknown> = { a: 1 };
  loop.self = loop;
  expect(() => JSON.stringify(scrub(loop))).not.toThrow();
});

test('an error during an outage arrives later', async () => {
  const port = await new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  // The backend is down when the error happens. The error must arrive after the backend is back.
  init({ apiKey: 'test-key', backendUrl: `ws://127.0.0.1:${port}/ws/agent` });
  captureException(new Error('while the backend is down password=hunter2hunter2'));
  expect(await flush(300)).toBe(false);

  const got: any[] = [];
  const server = new WebSocketServer({ port, host: '127.0.0.1' });
  server.on('connection', (ws) => ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    got.push(m);
    if (m.type === 'register') ws.send(JSON.stringify({ type: 'registered', payload: {} }));
  }));
  expect(await flush(15000)).toBe(true);
  await new Promise((r) => setTimeout(r, 200));
  shutdown();
  for (const c of server.clients) c.terminate();
  await new Promise((r) => server.close(r));

  const errors = got.filter((m) => m.type === 'exception');
  expect(errors).toHaveLength(1);
  expect(errors[0].payload.message).toContain('while the backend is down');
  expect(JSON.stringify(got)).not.toContain('hunter2hunter2');
}, 25000);

test('a flood of one error hides no other error', async () => {
  // A real capture, so the names of the fields are the real ones. The backend is down.
  const connect = jest.spyOn(BackendConnection.prototype, 'connect');
  init({ apiKey: 'test-key', backendUrl: 'ws://127.0.0.1:9/ws/agent' });
  const at = (n: number) => {
    const e = new Error(String(n));
    e.stack = `Error: ${n}\n    at sell (/app/shop.js:${n}:1)`;
    captureException(e);
  };
  at(1);
  for (let i = 0; i < 500; i++) at(2);
  for (let n = 3; n < 60; n++) at(n);
  await flush(1500);
  const waiting = (connect.mock.contexts[0] as any).messageQueue.map((m: any) => Number(JSON.parse(m.json).payload.message));
  shutdown();
  expect(waiting).toHaveLength(100);
  expect(new Set(waiting).size).toBe(59);
});
