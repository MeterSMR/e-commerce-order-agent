import { once } from 'node:events';
import dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type { Dispatcher } from 'undici';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

it.each([
  { host: 'models.test', proxy: false, bypass: '', tunneled: false },
  { host: '127.example.test', proxy: true, bypass: '', tunneled: true },
  { host: 'models.test', proxy: true, bypass: 'models.test', tunneled: false },
  { host: 'models.test', proxy: true, bypass: '*', tunneled: false },
  { host: '127.0.0.1', proxy: true, bypass: '', tunneled: false },
])('routes the SDK request through the expected path for $host, proxy=$proxy, NO_PROXY="$bypass"', async row => {
  // Both the endpoint and the CONNECT proxy run on loopback. No public DNS,
  // model generation, stored credentials or external service is involved.
  const lookup = dns.lookup;
  vi.spyOn(dns, 'lookup').mockImplementation((host, ...args) =>
    Reflect.apply(lookup, dns, [host === row.host ? '127.0.0.1' : host, ...args]));
  for (const key of ['http_proxy','https_proxy','all_proxy','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','no_proxy','NO_PROXY']) {
    vi.stubEnv(key, undefined);
  }
  vi.stubEnv('MODEL_PROVIDER', 'openai');
  vi.stubEnv('OPENAI_API_KEY', 'test-credential');
  const paths: string[] = [];
  const origin = createServer((request, response) => {
    paths.push(request.url ?? '');
    response.writeHead(200, {'content-type':'application/json'});
    response.end(JSON.stringify({object:'list', data:[]}));
  });
  const port = await listen(origin);
  vi.stubEnv('OPENAI_BASE_URL', `http://${row.host}:${port}/v1`);
  const proxy = createServer();
  const connections: string[] = [];
  const sockets = new Set<Socket>();
  proxy.on('connect', (request, socket, head) => {
    connections.push(request.url ?? '');
    const upstream = connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    sockets.add(upstream);
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  });
  const proxyPort = await listen(proxy);
  if (row.proxy) vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${proxyPort}`);
  vi.stubEnv('NO_PROXY', row.bypass);
  let dispatcher: Dispatcher | undefined;
  try {
    const { getOpenAIClient } = await import('@/lib/openai');
    const sdk = getOpenAIClient();
    dispatcher = sdk.fetchOptions?.dispatcher as Dispatcher | undefined;
    const {response} = await sdk.models.list({timeout: 3000}).withResponse();
    expect(response.status).toBe(200);
    expect(paths).toEqual(['/v1/models']);
    expect(connections).toEqual(row.tunneled ? [`${row.host}:${port}`] : []);
  } finally {
    await dispatcher?.destroy();
    for (const socket of sockets) socket.destroy();
    origin.closeAllConnections();
    proxy.closeAllConnections();
    await Promise.all([origin, proxy].map(server => new Promise<void>(done => server.close(() => done()))));
  }
});
