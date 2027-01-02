import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  createOpenRunnerHubServer as createRawOpenRunnerHubServer,
  computeTrackpointsHash,
  computeCanonicalSnapshotSha256,
  pruneOrphanTrackpointBlobs,
} from '../src/server.mjs';

const WHATWG_BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);

async function listenOnSafePort(server, host = '127.0.0.1') {
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve) => server.listen(0, host, resolve));
    const addr = server.address();
    if (addr && typeof addr === 'object' && !WHATWG_BAD_PORTS.has(addr.port)) {
      return addr.port;
    }
    await new Promise((resolve) => server.close(resolve));
  }
  throw new Error('Failed to bind an ephemeral port outside WHATWG_BAD_PORTS');
}

function createOpenRunnerHubServer(options) {
  const host = options.host ?? '127.0.0.1';
  if (options.port !== 0) {
    return createRawOpenRunnerHubServer(options);
  }
  let inner = createRawOpenRunnerHubServer(options);
  return {
    get server() {
      return inner.server;
    },
    get db() {
      return inner.db;
    },
    async listen() {
      for (let attempt = 0; attempt < 20; attempt++) {
        const res = await inner.listen();
        if (!WHATWG_BAD_PORTS.has(res.port)) {
          return res;
        }
        await inner.close();
        inner = createRawOpenRunnerHubServer({ ...options, host, port: 0 });
      }
      throw new Error('Failed to bind hub on an ephemeral port outside WHATWG_BAD_PORTS');
    },
    close() {
      return inner.close();
    },
  };
}

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrunner-hub-test-'));
  const dataDir = path.join(root, 'data');
  const webDir = path.join(root, 'public');
  const downloadsDir = path.join(root, 'downloads');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(webDir, { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });
  return { root, dataDir, webDir, downloadsDir };
}

function cleanupTempDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

function rawHttpRequest({ port, method = 'GET', path: reqPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function createMockLlmUpstream() {
  const receivedRequests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      receivedRequests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: rawBody,
      });

      if (req.method === 'GET' && req.url === '/v1/models') {
        const payload = JSON.stringify({
          object: 'list',
          data: [
            { id: 'qwen2.5:14b', object: 'model', owned_by: 'ollama' },
            { id: 'llama3.3:70b', object: 'model', owned_by: 'ollama' },
          ],
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        });
        res.end(payload);
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const parsed = rawBody ? JSON.parse(rawBody) : {};
        if (parsed.stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write('data: {"id":"cmpl-1","choices":[{"delta":{"content":"Keep "}}]}\n\n');
          setTimeout(() => {
            res.write('data: {"id":"cmpl-1","choices":[{"delta":{"content":"running!"}}]}\n\n');
            setTimeout(() => {
              res.write('data: [DONE]\n\n');
              res.end();
            }, 15);
          }, 15);
          return;
        }

        const reply = JSON.stringify({
          id: 'chatcmpl-mock-1',
          object: 'chat.completion',
          model: parsed.model ?? 'qwen2.5:14b',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'Threshold pace looks locked in at 4:15/km.',
              },
              finish_reason: 'stop',
            },
          ],
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(reply),
        });
        res.end(reply);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found in mock upstream' }));
    });
  });

  return {
    server,
    receivedRequests,
    async listen() {
      const port = await listenOnSafePort(server, '127.0.0.1');
      return { port, url: `http://127.0.0.1:${port}` };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('GET /health reports hub metadata, SQLite WAL mode, web status, and APK list', async () => {
  const dirs = makeTempDirs();
  fs.writeFileSync(path.join(dirs.webDir, 'index.html'), '<html><body>openRunner Web</body></html>');
  fs.writeFileSync(path.join(dirs.downloadsDir, 'openrunner-v0.1.0.apk'), 'APK-BINARY-DATA');

  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'secret-sync-token',
    llmUpstream: 'http://127.0.0.1:11434',
  });

  try {
    const { url } = await hub.listen();
    const res = await fetch(`${url}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const body = await res.json();
    assert.deepEqual(body, {
      ok: true,
      service: 'openrunner-hub',
      version: '0.1.0',
      syncProtocolVersion: 2,
      revision: 0,
      hasSyncToken: true,
      llmUpstreamConfigured: true,
      geminiProxyConfigured: false,
      geminiProxyPublic: false,
      geminiDefaultModel: 'gemini-4-helium',
      hasWeb: true,
      apkFiles: ['openrunner-v0.1.0.apk'],
    });

    const walRow = hub.db.prepare('PRAGMA journal_mode').get();
    assert.equal(String(walRow.journal_mode).toLowerCase(), 'wal');
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('CORS preflight OPTIONS * returns 204 with required headers', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
  });

  try {
    const { url } = await hub.listen();
    for (const route of ['/api/sync/snapshot', '/v1/chat/completions', '/health']) {
      const res = await fetch(`${url}${route}`, { method: 'OPTIONS' });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.ok(res.headers.get('access-control-allow-headers')?.includes('Authorization'));
      assert.ok(res.headers.get('access-control-allow-headers')?.includes('Content-Type'));
      const methods = res.headers.get('access-control-allow-methods') ?? '';
      for (const m of ['GET', 'POST', 'PUT', 'OPTIONS']) {
        assert.ok(methods.includes(m), `Expected ${m} in Access-Control-Allow-Methods`);
      }
    }
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync endpoints enforce Bearer token auth when OPENRUNNER_SYNC_TOKEN is set', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'super-secret-token-123',
  });

  try {
    const { url } = await hub.listen();

    // Missing token -> 401
    for (const [method, route] of [
      ['GET', '/api/sync/status'],
      ['GET', '/api/sync/snapshot'],
      ['PUT', '/api/sync/snapshot'],
      ['GET', '/api/sync/history'],
    ]) {
      const res = await fetch(`${url}${route}`, {
        method,
        body: method === 'PUT' ? JSON.stringify({ backupVersion: 1 }) : undefined,
        headers: method === 'PUT' ? { 'Content-Type': 'application/json' } : undefined,
      });
      assert.equal(res.status, 401, `${method} ${route} should reject missing token`);
      assert.equal(res.headers.get('www-authenticate')?.startsWith('Bearer'), true);
    }

    // Wrong token -> 401
    const wrongRes = await fetch(`${url}/api/sync/status`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrongRes.status, 401);

    // Valid token -> 200
    const okRes = await fetch(`${url}/api/sync/status`, {
      headers: { Authorization: 'Bearer super-secret-token-123' },
    });
    assert.equal(okRes.status, 200);
    const status = await okRes.json();
    assert.equal(status.revision, 0);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync PUT/GET snapshot round-trip, validation, revision increment, and 15-revision history trimming', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'sync-key',
    maxSnapshotBytes: 4096,
    historyLimit: 15,
  });

  const authHeaders = {
    Authorization: 'Bearer sync-key',
    'Content-Type': 'application/json',
  };

  try {
    const { url } = await hub.listen();

    // Empty DB -> GET snapshot returns 404
    const emptyGet = await fetch(`${url}/api/sync/snapshot`, {
      headers: { Authorization: 'Bearer sync-key' },
    });
    assert.equal(emptyGet.status, 404);

    // Invalid JSON -> 400
    const badJson = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: '{not-valid-json',
    });
    assert.equal(badJson.status, 400);

    // Missing backupVersion and data -> 400
    const missingSchema = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.equal(missingSchema.status, 400);

    // Exceeds MAX_SNAPSHOT_BYTES -> 413
    const oversized = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ backupVersion: 1, pad: 'x'.repeat(5000) }),
    });
    assert.equal(oversized.status, 413);

    // Valid openrunner-backup payload (has `data`)
    const backup1 = {
      format: 'openrunner-backup',
      schemaVersion: '1.0.0',
      exportedAt: '2026-12-29T07:00:00.000Z',
      data: {
        plans: [{ id: 'plan-1', title: 'Half Marathon Build' }],
        activities: [],
        personalRecords: [],
        shoes: [],
      },
    };
    const backup1Raw = JSON.stringify(backup1);
    const expectedSha1 = crypto.createHash('sha256').update(backup1Raw, 'utf8').digest('hex');

    const put1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Device': 'pixel-9-pro' },
      body: backup1Raw,
    });
    assert.equal(put1.status, 200);
    const put1Json = await put1.json();
    assert.equal(put1Json.ok, true);
    assert.equal(put1Json.revision, 1);
    assert.equal(put1Json.sizeBytes, Buffer.byteLength(backup1Raw, 'utf8'));
    assert.equal(put1Json.sha256, expectedSha1);
    assert.ok(put1Json.updatedAt);

    // GET /api/sync/status reflects revision 1 and deviceId
    const status1 = await (
      await fetch(`${url}/api/sync/status`, {
        headers: { Authorization: 'Bearer sync-key' },
      })
    ).json();
    assert.equal(status1.revision, 1);
    assert.equal(status1.deviceId, 'pixel-9-pro');
    assert.equal(status1.sha256, expectedSha1);
    assert.equal(status1.sizeBytes, Buffer.byteLength(backup1Raw, 'utf8'));

    // GET /api/sync/snapshot returns stored JSON with X-OpenRunner-Revision header
    const get1 = await fetch(`${url}/api/sync/snapshot`, {
      headers: { Authorization: 'Bearer sync-key' },
    });
    assert.equal(get1.status, 200);
    assert.equal(get1.headers.get('x-openrunner-revision'), '1');
    assert.ok(get1.headers.get('content-type')?.includes('application/json'));
    assert.deepEqual(await get1.json(), backup1);

    // Upload 17 more revisions (total 18) using `backupVersion`
    for (let rev = 2; rev <= 18; rev++) {
      const payload = JSON.stringify({
        backupVersion: 1,
        deviceId: `device-${rev}`,
        note: `snapshot-${rev}`,
      });
      const res = await fetch(`${url}/api/sync/snapshot`, {
        method: 'PUT',
        headers: authHeaders,
        body: payload,
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.revision, rev);
    }

    // History keeps only latest 15 revisions (18 down to 4)
    const historyRes = await fetch(`${url}/api/sync/history`, {
      headers: { Authorization: 'Bearer sync-key' },
    });
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.equal(historyJson.ok, true);
    assert.equal(historyJson.revisions.length, 15);
    assert.equal(historyJson.revisions[0].revision, 18);
    assert.equal(historyJson.revisions[0].deviceId, 'device-18');
    assert.equal(historyJson.revisions[14].revision, 4);

    // Health reflects latest revision 18
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.revision, 18);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('LLM proxy forwards /v1/models and /v1/chat/completions (JSON + SSE), enforces & strips API key, and returns 502 when unreachable', async () => {
  const dirs = makeTempDirs();
  const upstream = createMockLlmUpstream();
  const { url: upstreamUrl } = await upstream.listen();

  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    llmUpstream: upstreamUrl,
    llmApiKey: 'hub-llm-secret',
  });

  try {
    const { url } = await hub.listen();

    // Missing LLM API key -> 401
    const unauth = await fetch(`${url}/v1/models`);
    assert.equal(unauth.status, 401);

    // GET /v1/models with valid key -> 200 & Authorization header stripped upstream
    const modelsRes = await fetch(`${url}/v1/models`, {
      headers: { Authorization: 'Bearer hub-llm-secret' },
    });
    assert.equal(modelsRes.status, 200);
    assert.equal(modelsRes.headers.get('access-control-allow-origin'), '*');
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.data.length, 2);
    assert.equal(modelsJson.data[0].id, 'qwen2.5:14b');
    assert.equal(upstream.receivedRequests[0].headers.authorization, undefined);

    // POST /v1/chat/completions (JSON)
    const chatRes = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer hub-llm-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'qwen2.5:14b',
        messages: [{ role: 'user', content: 'How is my threshold pace?' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.headers.get('access-control-allow-origin'), '*');
    const chatJson = await chatRes.json();
    assert.equal(chatJson.choices[0].message.content, 'Threshold pace looks locked in at 4:15/km.');
    assert.equal(upstream.receivedRequests[1].headers.authorization, undefined);

    // POST /v1/chat/completions (streaming SSE)
    const sseRes = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer hub-llm-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'qwen2.5:14b',
        stream: true,
        messages: [{ role: 'user', content: 'Stream encouragement' }],
      }),
    });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get('access-control-allow-origin'), '*');
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('"Keep "'));
    assert.ok(sseText.includes('"running!"'));
    assert.ok(sseText.includes('data: [DONE]'));

    // Shut down upstream -> proxy returns clean JSON 502
    await upstream.close();
    const downRes = await fetch(`${url}/v1/models`, {
      headers: { Authorization: 'Bearer hub-llm-secret' },
    });
    assert.equal(downRes.status, 502);
    assert.equal(downRes.headers.get('access-control-allow-origin'), '*');
    const downJson = await downRes.json();
    assert.equal(downJson.ok, false);
    assert.equal(downJson.error, 'Bad Gateway');
  } finally {
    await hub.close();
    try {
      await upstream.close();
    } catch {
      // Already closed in unreachable test
    }
    cleanupTempDir(dirs.root);
  }
});

test('Downloads listing, APK serving, SHA256SUMS.txt, and path-traversal blocking', async () => {
  const dirs = makeTempDirs();
  const apkContent = Buffer.from('PK\x03\x04mock-openrunner-android-apk-bytes', 'binary');
  const apkSha = crypto.createHash('sha256').update(apkContent).digest('hex');
  fs.writeFileSync(path.join(dirs.downloadsDir, 'openrunner-v0.1.0.apk'), apkContent);
  fs.writeFileSync(
    path.join(dirs.downloadsDir, 'SHA256SUMS.txt'),
    `${apkSha}  openrunner-v0.1.0.apk\n`,
  );
  // Secret file outside downloads dir that traversal attacks attempt to reach
  fs.writeFileSync(path.join(dirs.root, 'secret.txt'), 'TOP-SECRET-OUTSIDE-DOWNLOADS');

  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
  });

  try {
    const { url, port } = await hub.listen();

    // GET /downloads/ HTML listing
    const listRes = await fetch(`${url}/downloads/`);
    assert.equal(listRes.status, 200);
    assert.ok(listRes.headers.get('content-type')?.includes('text/html'));
    const html = await listRes.text();
    assert.ok(html.includes('openrunner-v0.1.0.apk'));
    assert.ok(html.includes(apkSha));
    assert.ok(html.includes('/downloads/openrunner-v0.1.0.apk'));
    assert.ok(html.includes('SHA256SUMS.txt'));

    // GET /downloads/openrunner-v0.1.0.apk
    const apkRes = await fetch(`${url}/downloads/openrunner-v0.1.0.apk`);
    assert.equal(apkRes.status, 200);
    assert.equal(
      apkRes.headers.get('content-type'),
      'application/vnd.android.package-archive',
    );
    const downloadedBuf = Buffer.from(await apkRes.arrayBuffer());
    assert.deepEqual(downloadedBuf, apkContent);

    // GET /downloads/SHA256SUMS.txt
    const sumsRes = await fetch(`${url}/downloads/SHA256SUMS.txt`);
    assert.equal(sumsRes.status, 200);
    assert.ok((await sumsRes.text()).includes(apkSha));

    // Path-traversal attempts MUST all be rejected (never 200 and never leaking secret.txt)
    const traversalPaths = [
      '/downloads/../secret.txt',
      '/downloads/../../secret.txt',
      '/downloads/%2e%2e/secret.txt',
      '/downloads/..%2Fsecret.txt',
      '/downloads/..%5Csecret.txt',
      '/downloads/%252e%252e%252fsecret.txt',
      '/downloads/.hidden',
    ];
    for (const attackPath of traversalPaths) {
      const resp = await rawHttpRequest({ port, path: attackPath });
      assert.equal(
        resp.statusCode,
        403,
        `Expected 403 for traversal path "${attackPath}", got ${resp.statusCode}`,
      );
      assert.equal(resp.body.toString('utf8').includes('TOP-SECRET'), false);
    }
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Static web server serves assets, SPA fallback, empty-dir status JSON, and blocks traversal', async () => {
  const dirs = makeTempDirs();
  fs.writeFileSync(path.join(dirs.root, 'outside.txt'), 'DO-NOT-LEAK');

  // First test empty WEB_DIR -> returns clean status JSON
  const emptyHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
  });

  try {
    const { url } = await emptyHub.listen();
    const res = await fetch(`${url}/`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.service, 'openrunner-hub');
    assert.equal(json.hasWeb, false);
  } finally {
    await emptyHub.close();
  }

  // Now populate WEB_DIR with SPA index.html + JS asset
  fs.mkdirSync(path.join(dirs.webDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dirs.webDir, 'index.html'), '<!doctype html><h1>openRunner SPA</h1>');
  fs.writeFileSync(path.join(dirs.webDir, 'assets', 'main.js'), 'console.log("openRunner");');

  const webHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
  });

  try {
    const { url, port } = await webHub.listen();

    // Root serves index.html
    const rootRes = await fetch(`${url}/`);
    assert.equal(rootRes.status, 200);
    assert.ok(rootRes.headers.get('content-type')?.includes('text/html'));
    assert.ok((await rootRes.text()).includes('openRunner SPA'));

    // Asset serves JS with correct MIME type
    const jsRes = await fetch(`${url}/assets/main.js`);
    assert.equal(jsRes.status, 200);
    assert.ok(jsRes.headers.get('content-type')?.includes('application/javascript'));
    assert.equal(await jsRes.text(), 'console.log("openRunner");');

    // SPA route falls back to index.html
    const spaRes = await fetch(`${url}/plan/week-3`);
    assert.equal(spaRes.status, 200);
    assert.ok((await spaRes.text()).includes('openRunner SPA'));

    // Unknown /api/* route returns 404 JSON (not SPA HTML)
    const unknownApi = await fetch(`${url}/api/does-not-exist`);
    assert.equal(unknownApi.status, 404);
    assert.ok(unknownApi.headers.get('content-type')?.includes('application/json'));

    // Traversal on static server blocked with 403
    const traversal = await rawHttpRequest({ port, path: '/../outside.txt' });
    assert.equal(traversal.statusCode, 403);
    assert.equal(traversal.body.toString('utf8').includes('DO-NOT-LEAK'), false);
  } finally {
    await webHub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Open-access mode (no tokens), upstream /v1 suffix dedup, historical revision fetch, and APK byte ranges', async () => {
  const dirs = makeTempDirs();
  const apkContent = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz', 'utf8');
  fs.writeFileSync(path.join(dirs.downloadsDir, 'openrunner-range.apk'), apkContent);

  const upstream = createMockLlmUpstream();
  const { url: upstreamUrl } = await upstream.listen();

  // Pass upstream WITH trailing /v1 and leave syncToken + llmApiKey empty (tailnet open access)
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: '',
    llmUpstream: `${upstreamUrl}/v1`,
    llmApiKey: '',
  });

  try {
    const { url } = await hub.listen();

    // Sync works without Authorization header when OPENRUNNER_SYNC_TOKEN is unset
    const put1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backupVersion: 1, tag: 'v1' }),
    });
    assert.equal(put1.status, 200);
    const put2 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backupVersion: 1, tag: 'v2' }),
    });
    assert.equal(put2.status, 200);

    // Fetch specific historical revision 1
    const rev1 = await fetch(`${url}/api/sync/snapshot?revision=1`);
    assert.equal(rev1.status, 200);
    assert.equal(rev1.headers.get('x-openrunner-revision'), '1');
    assert.deepEqual(await rev1.json(), { backupVersion: 1, tag: 'v1' });

    // LLM proxy works without API key and deduplicates /v1 suffix
    const modelsRes = await fetch(`${url}/v1/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.data[0].id, 'qwen2.5:14b');
    assert.equal(upstream.receivedRequests[0].url, '/v1/models');

    // APK Range request returns 206 Partial Content
    const rangeRes = await fetch(`${url}/downloads/openrunner-range.apk`, {
      headers: { Range: 'bytes=0-9' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-9/${apkContent.length}`);
    assert.equal(await rangeRes.text(), '0123456789');
  } finally {
    await hub.close();
    await upstream.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync data safety: OCC 409 conflict, Force bypass, 422 EmptyWipeBlocked, and identical payload dedup', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'safety-token',
  });

  const baseHeaders = {
    Authorization: 'Bearer safety-token',
    'Content-Type': 'application/json',
  };

  try {
    const { url } = await hub.listen();

    const nonEmptyPayload = JSON.stringify({
      backupVersion: '1.0.0',
      data: {
        plans: [],
        activities: [{ id: 'act-1', distanceMeters: 5000 }],
        prs: [],
        shoes: [],
      },
    });
    const emptyPayload = JSON.stringify({
      backupVersion: '1.0.0',
      data: { plans: [], activities: [], prs: [], shoes: [] },
    });
    const updatedPayload = JSON.stringify({
      backupVersion: '1.0.0',
      data: {
        plans: [],
        activities: [{ id: 'act-1', distanceMeters: 5000 }, { id: 'act-2', distanceMeters: 10000 }],
        prs: [],
        shoes: [],
      },
    });

    // 1. Initial push with expected revision 0 succeeds -> rev 1
    const r1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '0' },
      body: nonEmptyPayload,
    });
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.revision, 1);

    // 2. Identical payload dedup -> rev stays 1, unchanged: true
    const rDup = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '1' },
      body: nonEmptyPayload,
    });
    assert.equal(rDup.status, 200);
    assert.equal(rDup.headers.get('x-openrunner-unchanged'), '1');
    const jDup = await rDup.json();
    assert.equal(jDup.revision, 1);
    assert.equal(jDup.unchanged, true);

    // 3. Stale expected revision -> 409 Conflict
    const rConflict = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '0' },
      body: updatedPayload,
    });
    assert.equal(rConflict.status, 409);
    const jConflict = await rConflict.json();
    assert.equal(jConflict.error, 'Conflict');
    assert.equal(jConflict.currentRevision, 1);

    // 4. Empty wipe against non-empty cloud snapshot -> 422 EmptyWipeBlocked
    const rWipe = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '1' },
      body: emptyPayload,
    });
    assert.equal(rWipe.status, 422);
    const jWipe = await rWipe.json();
    assert.equal(jWipe.error, 'EmptyWipeBlocked');
    assert.equal(jWipe.currentRevision, 1);

    // 5. Force overwrite bypasses 409 -> rev 2
    const rForce = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '0', 'X-OpenRunner-Force': '1' },
      body: updatedPayload,
    });
    assert.equal(rForce.status, 200);
    const jForce = await rForce.json();
    assert.equal(jForce.revision, 2);

    // 6. Explicit Allow-Empty header permits intentional reset -> rev 3
    const rAllowEmpty = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...baseHeaders, 'X-OpenRunner-Expected-Revision': '2', 'X-OpenRunner-Allow-Empty': '1' },
      body: emptyPayload,
    });
    assert.equal(rAllowEmpty.status, 200);
    const jAllowEmpty = await rAllowEmpty.json();
    assert.equal(jAllowEmpty.revision, 3);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Gemini proxy reports health flag, enforces syncToken auth, injects x-goog-api-key, strips /gemini + key param + Authorization, and returns 503 when unset', async () => {
  const dirs = makeTempDirs();
  const receivedRequests = [];
  const geminiUpstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      receivedRequests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const reply = JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: 'Easy recovery run looks great today.' }],
            },
          },
        ],
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(reply),
      });
      res.end(reply);
    });
  });

  const upstreamPort = await listenOnSafePort(geminiUpstream, '127.0.0.1');
  const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

  // 1. Hub without OPENRUNNER_GEMINI_API_KEY -> health reports false, route returns 503
  const unconfiguredHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'hub-sync-secret',
    geminiUpstream: upstreamUrl,
    geminiApiKey: '',
  });

  try {
    const { url } = await unconfiguredHub.listen();
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.geminiProxyConfigured, false);

    const rootInfo = await (await fetch(`${url}/`)).json();
    assert.equal(rootInfo.endpoints.geminiProxy, '/gemini/*');

    const preflight = await fetch(`${url}/gemini/v1beta/models`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.ok(preflight.headers.get('access-control-allow-headers')?.includes('x-goog-api-key'));

    const unauth = await fetch(`${url}/gemini/v1beta/models`);
    assert.equal(unauth.status, 401);

    const unavailable = await fetch(`${url}/gemini/v1beta/models`, {
      headers: { Authorization: 'Bearer hub-sync-secret' },
    });
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), {
      ok: false,
      error: 'Service Unavailable',
      message: 'OPENRUNNER_GEMINI_API_KEY is not configured on hub',
    });
  } finally {
    await unconfiguredHub.close();
  }

  // 2. Hub with OPENRUNNER_GEMINI_API_KEY -> health reports true, enforces auth, proxies & injects key
  const configuredHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'hub-sync-secret',
    geminiUpstream: `${upstreamUrl}/`,
    geminiApiKey: 'test-gemini-server-key',
  });

  try {
    const { url } = await configuredHub.listen();
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.geminiProxyConfigured, true);

    // Missing token -> 401
    const missingAuth = await fetch(
      `${url}/gemini/v1beta/models/gemini-2.5-flash:generateContent`,
      { method: 'POST', body: '{}' },
    );
    assert.equal(missingAuth.status, 401);

    // Wrong token -> 401
    const wrongAuth = await fetch(
      `${url}/gemini/v1beta/models/gemini-2.5-flash:generateContent`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token' },
        body: '{}',
      },
    );
    assert.equal(wrongAuth.status, 401);

    // Valid token -> 200, strips /gemini, strips client Authorization + x-goog-api-key + key query param
    const requestBody = JSON.stringify({
      contents: [{ parts: [{ text: 'Give me a short recovery tip.' }] }],
    });
    const proxyRes = await fetch(
      `${url}/gemini/v1beta/models/gemini-2.5-flash:generateContent?alt=json&key=client-supplied-key`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer hub-sync-secret',
          'x-goog-api-key': 'client-header-key',
          'Content-Type': 'application/json',
        },
        body: requestBody,
      },
    );
    assert.equal(proxyRes.status, 200);
    assert.equal(proxyRes.headers.get('access-control-allow-origin'), '*');
    const proxyJson = await proxyRes.json();
    assert.equal(
      proxyJson.candidates[0].content.parts[0].text,
      'Easy recovery run looks great today.',
    );

    assert.equal(receivedRequests.length, 1);
    const forwarded = receivedRequests[0];
    assert.equal(forwarded.method, 'POST');
    assert.equal(forwarded.url, '/v1beta/models/gemini-2.5-flash:generateContent?alt=json');
    assert.equal(forwarded.headers.authorization, undefined);
    assert.equal(forwarded.headers['x-goog-api-key'], 'test-gemini-server-key');
    assert.equal(forwarded.headers.host, `127.0.0.1:${upstreamPort}`);
    assert.equal(forwarded.body, requestBody);
  } finally {
    await configuredHub.close();
    await new Promise((resolve) => geminiUpstream.close(resolve));
    cleanupTempDir(dirs.root);
  }
});

test('Gemini public proxy mode allows unauthenticated /gemini/* while keeping /api/sync/* locked behind syncToken', async () => {
  const dirs = makeTempDirs();
  const receivedRequests = [];
  const geminiUpstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      receivedRequests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const reply = JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: 'Tempo run looks solid.' }],
            },
          },
        ],
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(reply),
      });
      res.end(reply);
    });
  });

  const upstreamPort = await listenOnSafePort(geminiUpstream, '127.0.0.1');
  const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

  const publicHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'hub-sync-secret',
    geminiUpstream: upstreamUrl,
    geminiApiKey: 'server-side-gemini-key',
    geminiProxyPublic: true,
    geminiDefaultModel: '  gemini-4-helium  ',
  });

  try {
    const { url } = await publicHub.listen();

    // /health advertises geminiProxyPublic: true and trimmed geminiDefaultModel
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.geminiProxyConfigured, true);
    assert.equal(health.geminiProxyPublic, true);
    assert.equal(health.geminiDefaultModel, 'gemini-4-helium');

    // /gemini/* succeeds WITHOUT Authorization header and injects server-side API key
    const requestBody = JSON.stringify({
      contents: [{ parts: [{ text: 'Give me a tempo cue.' }] }],
    });
    const proxyRes = await fetch(
      `${url}/gemini/v1beta/models/gemini-4-helium:generateContent?key=client-key`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'client-header-key',
        },
        body: requestBody,
      },
    );
    assert.equal(proxyRes.status, 200);
    const proxyJson = await proxyRes.json();
    assert.equal(proxyJson.candidates[0].content.parts[0].text, 'Tempo run looks solid.');
    assert.equal(receivedRequests.length, 1);
    assert.equal(receivedRequests[0].url, '/v1beta/models/gemini-4-helium:generateContent');
    assert.equal(receivedRequests[0].headers['x-goog-api-key'], 'server-side-gemini-key');
    assert.equal(receivedRequests[0].headers.authorization, undefined);

    // /api/sync/snapshot MUST still reject unauthenticated callers with 401
    const unauthSnapshot = await fetch(`${url}/api/sync/snapshot`);
    assert.equal(unauthSnapshot.status, 401);
    const unauthStatus = await fetch(`${url}/api/sync/status`);
    assert.equal(unauthStatus.status, 401);
  } finally {
    await publicHub.close();
  }

  // When geminiApiKey is missing, /health must report geminiProxyPublic: false even if flag is true
  const unkeyedPublicHub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'hub-sync-secret',
    geminiUpstream: upstreamUrl,
    geminiApiKey: '',
    geminiProxyPublic: 'yes',
    geminiDefaultModel: 'gemini-3-flash-preview',
  });

  try {
    const { url } = await unkeyedPublicHub.listen();
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.geminiProxyConfigured, false);
    assert.equal(health.geminiProxyPublic, false);
    assert.equal(health.geminiDefaultModel, 'gemini-3-flash-preview');

    // No 401 when public proxy flag is true, returns 503 because key is unset
    const res = await fetch(`${url}/gemini/v1beta/models`);
    assert.equal(res.status, 503);
  } finally {
    await unkeyedPublicHub.close();
    await new Promise((resolve) => geminiUpstream.close(resolve));
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2: blob upload/hashes/fetch, slim PUT -> full v1 GET parity, ?slim=1 pull, 409 MissingTrackpointBlobs, and auth', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'v2-secret',
  });

  const authHeaders = {
    Authorization: 'Bearer v2-secret',
    'Content-Type': 'application/json',
  };

  const trackpointsA = [
    { seq: 0, timestampMs: 1700000000000, lat: 37.7749, lon: -122.4194, elevationM: 12.5, cumDistanceM: 0, isPaused: false, hrBpm: 140, cadenceSpm: 172 },
    { seq: 1, timestampMs: 1700000001000, lat: 37.775, lon: -122.4193, elevationM: 12.7, cumDistanceM: 14.2, isPaused: false, hrBpm: 142, cadenceSpm: 174 },
  ];
  const hashA = computeTrackpointsHash(trackpointsA);

  try {
    const { url } = await hub.listen();

    // 1. /health advertises syncProtocolVersion: 2
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.syncProtocolVersion, 2);

    // 2. Auth enforcement on all 3 v2 blob endpoints
    for (const [method, route, body] of [
      ['GET', '/api/sync/trackpoints/hashes', undefined],
      ['POST', '/api/sync/trackpoints/upload', JSON.stringify({ blobs: [] })],
      ['POST', '/api/sync/trackpoints/fetch', JSON.stringify({ hashes: [] })],
    ]) {
      const unauth = await fetch(`${url}${route}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body,
      });
      assert.equal(unauth.status, 401, `${method} ${route} must require Bearer auth`);
    }

    // 3. Upload validation rejects bad entries
    const badUpload = await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ blobs: [{ hash: '', points: trackpointsA }] }),
    });
    assert.equal(badUpload.status, 400);

    // 4. PUT slim snapshot referencing unknown hash -> 409 MissingTrackpointBlobs (no revision advance!)
    const missingPut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '0' },
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          profile: { id: 'athlete-1', locale: 'en' },
          plans: [],
          activities: [
            { id: 'act-a', distanceMeters: 5000, trackpointsHash: hashA, trackpointCount: 2 },
          ],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(missingPut.status, 409);
    const missingJson = await missingPut.json();
    assert.equal(missingJson.ok, false);
    assert.equal(missingJson.error, 'MissingTrackpointBlobs');
    assert.deepEqual(missingJson.missingHashes, [hashA]);
    const statusAfter409 = await (
      await fetch(`${url}/api/sync/status`, { headers: { Authorization: 'Bearer v2-secret' } })
    ).json();
    assert.equal(statusAfter409.revision, 0);

    // 5. Upload blob A (idempotent on duplicate upload)
    const up1 = await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        blobs: [{ hash: hashA, activityId: 'act-a', points: trackpointsA }],
      }),
    });
    assert.equal(up1.status, 200);
    assert.deepEqual(await up1.json(), { ok: true, stored: 1, totalRequested: 1 });

    const upDup = await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        blobs: [{ hash: hashA, activityId: 'act-a', points: trackpointsA }],
      }),
    });
    assert.equal(upDup.status, 200);
    assert.deepEqual(await upDup.json(), { ok: true, stored: 0, totalRequested: 1 });

    // 6. Hashes & fetch endpoints
    const hashesJson = await (
      await fetch(`${url}/api/sync/trackpoints/hashes`, {
        headers: { Authorization: 'Bearer v2-secret' },
      })
    ).json();
    assert.deepEqual(hashesJson, { ok: true, hashes: [hashA] });

    const fetchJson = await (
      await fetch(`${url}/api/sync/trackpoints/fetch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hashes: [hashA, 'missing-hash-999'] }),
      })
    ).json();
    assert.equal(fetchJson.ok, true);
    assert.deepEqual(fetchJson.blobs[hashA], trackpointsA);
    assert.deepEqual(fetchJson.missingHashes, ['missing-hash-999']);

    // 7. Slim PUT (0 inline trackpoint bytes) -> full v1 GET returns hydrated trackpoints!
    const slimPut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '0' },
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          profile: { id: 'athlete-1', locale: 'en' },
          plans: [],
          activities: [
            { id: 'act-a', distanceMeters: 5000, trackpointsHash: hashA, trackpointCount: 2 },
          ],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(slimPut.status, 200);
    const slimPutJson = await slimPut.json();
    assert.equal(slimPutJson.revision, 1);

    const v1FullGet = await fetch(`${url}/api/sync/snapshot`, {
      headers: { Authorization: 'Bearer v2-secret' },
    });
    assert.equal(v1FullGet.status, 200);
    const v1FullText = await v1FullGet.text();
    assert.equal(
      crypto.createHash('sha256').update(v1FullText, 'utf8').digest('hex'),
      v1FullGet.headers.get('x-openrunner-sha256'),
    );
    const v1FullJson = JSON.parse(v1FullText);
    assert.deepEqual(v1FullJson.data.activities[0].trackpoints, trackpointsA);
    assert.equal(v1FullJson.data.activities[0].trackpointsHash, hashA);

    // 8. ?slim=1 GET strips inline trackpoints while keeping trackpointsHash & trackpointCount
    const slimGet = await fetch(`${url}/api/sync/snapshot?slim=1`, {
      headers: { Authorization: 'Bearer v2-secret' },
    });
    assert.equal(slimGet.status, 200);
    const slimGetText = await slimGet.text();
    assert.equal(
      crypto.createHash('sha256').update(slimGetText, 'utf8').digest('hex'),
      slimGet.headers.get('x-openrunner-sha256'),
    );
    const slimGetJson = JSON.parse(slimGetText);
    assert.equal(slimGetJson.data.activities[0].trackpoints, undefined);
    assert.equal(slimGetJson.data.activities[0].trackpointsHash, hashA);
    assert.equal(slimGetJson.data.activities[0].trackpointCount, 2);

    // 9. Identical slim PUT deduplicates against hydrated revision 1 (unchanged: true)
    const dupSlimPut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '1' },
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          profile: { id: 'athlete-1', locale: 'en' },
          plans: [],
          activities: [
            { id: 'act-a', distanceMeters: 5000, trackpointsHash: hashA, trackpointCount: 2 },
          ],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(dupSlimPut.status, 200);
    const dupSlimPutJson = await dupSlimPut.json();
    assert.equal(dupSlimPutJson.revision, 1);
    assert.equal(dupSlimPutJson.unchanged, true);

    // 10. v1 client pushes inline trackpoints (no hash) -> server auto-caches blob for ?slim=1
    const trackpointsB = [
      { seq: 0, timestampMs: 1700000100000, lat: 37.78, lon: -122.41, elevationM: 20, cumDistanceM: 0, isPaused: false },
      { seq: 1, timestampMs: 1700000101000, lat: 37.781, lon: -122.411, elevationM: 21, cumDistanceM: 140, isPaused: false },
    ];
    const v1Put = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '1' },
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          profile: { id: 'athlete-1', locale: 'en' },
          plans: [],
          activities: [
            { id: 'act-b', distanceMeters: 140, trackpoints: trackpointsB },
          ],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(v1Put.status, 200);
    const slimAfterV1 = await (
      await fetch(`${url}/api/sync/snapshot?slim=1`, {
        headers: { Authorization: 'Bearer v2-secret' },
      })
    ).json();
    const actBSlim = slimAfterV1.data.activities[0];
    assert.equal(actBSlim.trackpoints, undefined);
    assert.equal(actBSlim.trackpointCount, 2);
    assert.match(actBSlim.trackpointsHash, /^[0-9a-f]{16}$/);

    const hashesAfterV1 = await (
      await fetch(`${url}/api/sync/trackpoints/hashes`, {
        headers: { Authorization: 'Bearer v2-secret' },
      })
    ).json();
    assert.ok(hashesAfterV1.hashes.includes(actBSlim.trackpointsHash));
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P0-5 & P2-9: hash mismatch/malformed rejection and poisoned blob self-heal across all 3 paths', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p05-secret',
  });

  const authHeaders = {
    Authorization: 'Bearer p05-secret',
    'Content-Type': 'application/json',
  };

  const validPtsA = [
    { seq: 0, timestampMs: 1700001000000, lat: 37.77, lon: -122.42, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700001001000, lat: 37.771, lon: -122.421, cumDistanceM: 12.3 },
  ];
  const hashA = computeTrackpointsHash(validPtsA);

  const validPtsB = [
    { seq: 0, timestampMs: 1700002000000, lat: 40.71, lon: -74.0, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700002001000, lat: 40.711, lon: -74.001, cumDistanceM: 15.0 },
  ];
  const hashB = computeTrackpointsHash(validPtsB);

  const validPtsC = [
    { seq: 0, timestampMs: 1700003000000, lat: 51.5, lon: -0.12, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700003001000, lat: 51.501, lon: -0.121, cumDistanceM: 11.1 },
  ];
  const hashC = computeTrackpointsHash(validPtsC);

  const poisonPts = [
    { seq: 0, timestampMs: 1700009999000, lat: 0, lon: 0, cumDistanceM: 99999 },
  ];

  try {
    const { url } = await hub.listen();

    // P2-9: computeTrackpointsHash rejects malformed non-object entries like [null]
    assert.throws(() => computeTrackpointsHash([null]), TypeError);
    assert.throws(() => computeTrackpointsHash(['bad']), TypeError);

    // Upload validation rejects hash mismatch, empty array, [null], primitives, missing required fields
    const badPayloads = [
      { blobs: [{ hash: 'deadbeefdeadbeef', points: validPtsA }], err: 'TrackpointHashMismatch' },
      { blobs: [{ hash: hashA, points: [] }], err: 'InvalidTrackpoints' },
      { blobs: [{ hash: hashA, points: [null] }], err: 'InvalidTrackpoints' },
      { blobs: [{ hash: hashA, points: [42] }], err: 'InvalidTrackpoints' },
      { blobs: [{ hash: hashA, points: [{ timestampMs: 'nope', cumDistanceM: 0 }] }], err: 'InvalidTrackpoints' },
      { blobs: [{ hash: hashA, points: [{ timestampMs: 1000, cumDistanceM: null }] }], err: 'InvalidTrackpoints' },
    ];
    for (const { blobs, err } of badPayloads) {
      const res = await fetch(`${url}/api/sync/trackpoints/upload`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ blobs }),
      });
      assert.equal(res.status, 400, `Expected 400 for ${err}`);
      const json = await res.json();
      assert.equal(json.error, err);
    }

    // Inline snapshot PUT also rejects malformed [null] and mismatched hash
    const badInlineNull = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-bad', trackpoints: [null] }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(badInlineNull.status, 400);

    const badInlineHash = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-bad-h', trackpointsHash: '0000000000000000', trackpoints: validPtsA }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(badInlineHash.status, 400);
    assert.equal((await badInlineHash.json()).error, 'TrackpointHashMismatch');

    // Simulate previously poisoned DB rows for hashA, hashB, hashC
    const insertPoison = hub.db.prepare(
      'INSERT INTO trackpoint_blobs (hash, activity_id, point_count, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    insertPoison.run(hashA, 'act-a', 1, JSON.stringify(poisonPts), '2026-01-01T00:00:00.000Z');
    insertPoison.run(hashB, 'act-b', 1, JSON.stringify(poisonPts), '2026-01-01T00:00:00.000Z');
    insertPoison.run(hashC, 'act-c', 1, JSON.stringify(poisonPts), '2026-01-01T00:00:00.000Z');

    // Fetch refuses to serve poisoned blob A
    const fetchPoison = await (
      await fetch(`${url}/api/sync/trackpoints/fetch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hashes: [hashA] }),
      })
    ).json();
    assert.equal(fetchPoison.blobs[hashA], undefined);
    assert.deepEqual(fetchPoison.missingHashes, [hashA]);

    // Slim PUT referencing poisoned blob A refuses to commit (409 MissingTrackpointBlobs)
    const slimPoisonPut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-a', trackpointsHash: hashA, trackpointCount: 2 }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(slimPoisonPut.status, 409);
    assert.equal((await slimPoisonPut.json()).error, 'MissingTrackpointBlobs');

    // Self-heal path 1: POST /api/sync/trackpoints/upload heals hashA
    const healUpload = await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ blobs: [{ hash: hashA, activityId: 'act-a', points: validPtsA }] }),
    });
    assert.equal(healUpload.status, 200);
    assert.deepEqual(await healUpload.json(), { ok: true, stored: 1, totalRequested: 1, healed: 1 });

    const fetchHealedA = await (
      await fetch(`${url}/api/sync/trackpoints/fetch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hashes: [hashA] }),
      })
    ).json();
    assert.deepEqual(fetchHealedA.blobs[hashA], validPtsA);

    // Self-heal path 2: inline PUT /api/sync/snapshot heals hashB
    const healInlinePut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [
            { id: 'act-b', trackpointsHash: hashB, trackpoints: validPtsB },
          ],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(healInlinePut.status, 200);
    const fetchHealedB = await (
      await fetch(`${url}/api/sync/trackpoints/fetch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hashes: [hashB] }),
      })
    ).json();
    assert.deepEqual(fetchHealedB.blobs[hashB], validPtsB);

    // Self-heal path 3: GET /api/sync/snapshot?slim=1 heals hashC from legacy snapshot row
    hub.db
      .prepare('INSERT INTO sync_snapshots (created_at, device_id, sha256, size_bytes, payload_json) VALUES (?, ?, ?, ?, ?)')
      .run(
        '2026-01-02T00:00:00.000Z',
        'legacy',
        'legacy-sha',
        10,
        JSON.stringify({
          backupVersion: '1.0.0',
          data: {
            plans: [],
            activities: [
              { id: 'act-c', trackpointsHash: hashC, trackpoints: validPtsC },
              { id: 'act-bad-legacy', trackpointsHash: 'badbadbadbadbad0', trackpoints: validPtsA },
            ],
            prs: [],
            shoes: [],
          },
        }),
      );
    const slimRes = await (
      await fetch(`${url}/api/sync/snapshot?slim=1`, {
        headers: { Authorization: 'Bearer p05-secret' },
      })
    ).json();
    assert.equal(slimRes.data.activities[0].trackpoints, undefined);
    assert.equal(slimRes.data.activities[0].trackpointsHash, hashC);
    // Mismatched legacy activity is left un-stripped and NOT cached under the bad hash
    assert.deepEqual(slimRes.data.activities[1].trackpoints, validPtsA);
    const fetchHealedC = await (
      await fetch(`${url}/api/sync/trackpoints/fetch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ hashes: [hashC, 'badbadbadbadbad0'] }),
      })
    ).json();
    assert.deepEqual(fetchHealedC.blobs[hashC], validPtsC);
    assert.deepEqual(fetchHealedC.missingHashes, ['badbadbadbadbad0']);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P1-10: rejects inconsistent activity summaries with trackpointCount > 0 and no points/hash', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p110-secret',
  });
  const authHeaders = {
    Authorization: 'Bearer p110-secret',
    'Content-Type': 'application/json',
  };

  try {
    const { url } = await hub.listen();

    // Missing both trackpoints and trackpointsHash while claiming count > 0 -> 400
    const bad1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-missing', trackpointCount: 2000 }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(bad1.status, 400);
    assert.equal((await bad1.json()).error, 'InconsistentTrackpointSummary');

    // Empty inline array while claiming count > 0 and no hash -> 400
    const bad2 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-empty-claim', trackpoints: [], trackpointCount: 5 }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(bad2.status, 400);
    assert.equal((await bad2.json()).error, 'InconsistentTrackpointSummary');

    // Valid cleared track (trackpoints: [], trackpointCount: 0, no hash) -> 200
    const okCleared = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: [{ id: 'act-cleared', trackpoints: [], trackpointCount: 0 }],
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(okCleared.status, 200);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P1-12: fetch batch cap (400), cumulative byte budgets (413), and hashes pagination', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p112-secret',
    maxSnapshotBytes: 1800,
  });
  const authHeaders = {
    Authorization: 'Bearer p112-secret',
    'Content-Type': 'application/json',
  };

  function makePoints(seed, count = 8) {
    return Array.from({ length: count }, (_, i) => ({
      seq: i,
      timestampMs: 1700000000000 + seed * 100000 + i * 1000,
      lat: 37.77 + i * 0.0001,
      lon: -122.41 - i * 0.0001,
      cumDistanceM: i * 10,
    }));
  }

  try {
    const { url } = await hub.listen();

    // 1. Fetch > 64 hashes -> 400
    const tooManyHashes = Array.from({ length: 65 }, (_, i) => `h-${i}`);
    const batchRes = await fetch(`${url}/api/sync/trackpoints/fetch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ hashes: tooManyHashes }),
    });
    assert.equal(batchRes.status, 400);

    // 2. Upload 3 individual blobs (~800 bytes each; each fits under 1800 byte limit)
    const blobs = [1, 2, 3].map((seed) => {
      const points = makePoints(seed, 8);
      return { hash: computeTrackpointsHash(points), activityId: `act-${seed}`, points };
    });
    for (const blob of blobs) {
      const up = await fetch(`${url}/api/sync/trackpoints/upload`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ blobs: [blob] }),
      });
      assert.equal(up.status, 200);
    }

    // 3. Fetching all 3 blobs together exceeds maxSnapshotBytes (1800) -> 413
    const oversizeFetch = await fetch(`${url}/api/sync/trackpoints/fetch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ hashes: blobs.map((b) => b.hash) }),
    });
    assert.equal(oversizeFetch.status, 413);

    // 4. Slim PUT referencing all 3 blobs now succeeds (200, slim-at-rest);
    //    GET ?slim=1 succeeds (200), while legacy full GET exceeds hydrated maxSnapshotBytes -> 413
    const slimPut = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: {
          plans: [],
          activities: blobs.map((b) => ({
            id: b.activityId,
            trackpointsHash: b.hash,
            trackpointCount: b.points.length,
          })),
          prs: [],
          shoes: [],
        },
      }),
    });
    assert.equal(slimPut.status, 200);
    const slimPutJson = await slimPut.json();
    assert.equal(slimPutJson.revision, 1);

    const slimGet = await fetch(`${url}/api/sync/snapshot?slim=1`, {
      headers: { Authorization: 'Bearer p112-secret' },
    });
    assert.equal(slimGet.status, 200);
    const slimGetJson = await slimGet.json();
    assert.equal(slimGetJson.data.activities.length, 3);
    for (const act of slimGetJson.data.activities) {
      assert.equal(act.trackpoints, undefined);
      assert.equal(act.trackpointCount, 8);
    }

    const fullGet = await fetch(`${url}/api/sync/snapshot`, {
      headers: { Authorization: 'Bearer p112-secret' },
    });
    assert.equal(fullGet.status, 413);

    const status = await (
      await fetch(`${url}/api/sync/status`, { headers: { Authorization: 'Bearer p112-secret' } })
    ).json();
    assert.equal(status.revision, 1);

    // 5. GET /api/sync/trackpoints/hashes pagination (?limit=&cursor=)
    const badLimit = await fetch(`${url}/api/sync/trackpoints/hashes?limit=0`, {
      headers: { Authorization: 'Bearer p112-secret' },
    });
    assert.equal(badLimit.status, 400);

    const page1 = await (
      await fetch(`${url}/api/sync/trackpoints/hashes?limit=2`, {
        headers: { Authorization: 'Bearer p112-secret' },
      })
    ).json();
    assert.equal(page1.ok, true);
    assert.equal(page1.hashes.length, 2);
    assert.equal(page1.nextCursor, page1.hashes[1]);

    const page2 = await (
      await fetch(
        `${url}/api/sync/trackpoints/hashes?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`,
        { headers: { Authorization: 'Bearer p112-secret' } },
      )
    ).json();
    assert.equal(page2.ok, true);
    assert.equal(page2.hashes.length, 1);
    assert.equal(page2.nextCursor, undefined);

    const expectedSorted = blobs.map((b) => b.hash).sort();
    assert.deepEqual([...page1.hashes, ...page2.hashes], expectedSorted);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P1-14: orphan blob GC deletes expired unreferenced blobs on history trim while keeping live & grace-window blobs', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p114-secret',
    historyLimit: 5,
    blobGcGraceMs: 25,
  });
  const authHeaders = {
    Authorization: 'Bearer p114-secret',
    'Content-Type': 'application/json',
  };

  const makeAct = (id, ts) => {
    const trackpoints = [
      { seq: 0, timestampMs: ts, lat: 37.77, lon: -122.41, cumDistanceM: 0 },
      { seq: 1, timestampMs: ts + 1000, lat: 37.771, lon: -122.411, cumDistanceM: 10 },
    ];
    return {
      id,
      trackpoints,
      trackpointsHash: computeTrackpointsHash(trackpoints),
      trackpointCount: trackpoints.length,
    };
  };

  try {
    const { url } = await hub.listen();

    const actRev1 = makeAct('act-rev1', 1700010000000);
    const orphanOld = makeAct('orphan-old', 1700020000000);
    const orphanFresh = makeAct('orphan-fresh', 1700030000000);
    const keptActs = [2, 3, 4, 5, 6].map((n) => makeAct(`act-rev${n}`, 1700040000000 + n * 10000));

    // Upload old orphan blob (never referenced)
    await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ blobs: [{ hash: orphanOld.trackpointsHash, points: orphanOld.trackpoints }] }),
    });

    // Rev 1 references actRev1
    const r1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        backupVersion: '1.0.0',
        data: { plans: [], activities: [actRev1], prs: [], shoes: [] },
      }),
    });
    assert.equal(r1.status, 200);

    // Wait past grace window (25ms)
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Upload a fresh orphan blob just before history trim (must survive grace period)
    await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ blobs: [{ hash: orphanFresh.trackpointsHash, points: orphanFresh.trackpoints }] }),
    });

    // Push revs 2..6 so historyLimit=5 trims rev 1 and triggers automatic orphan blob GC
    for (const act of keptActs) {
      const res = await fetch(`${url}/api/sync/snapshot`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          backupVersion: '1.0.0',
          data: { plans: [], activities: [act], prs: [], shoes: [] },
        }),
      });
      assert.equal(res.status, 200);
    }

    const hashesJson = await (
      await fetch(`${url}/api/sync/trackpoints/hashes`, {
        headers: { Authorization: 'Bearer p114-secret' },
      })
    ).json();
    assert.equal(hashesJson.hashes.includes(actRev1.trackpointsHash), false, 'expired rev 1 blob should be pruned');
    assert.equal(hashesJson.hashes.includes(orphanOld.trackpointsHash), false, 'expired orphan blob should be pruned');
    assert.equal(hashesJson.hashes.includes(orphanFresh.trackpointsHash), true, 'fresh orphan within grace period must survive');
    for (const act of keptActs) {
      assert.equal(hashesJson.hashes.includes(act.trackpointsHash), true, `retained blob ${act.id} must survive`);
    }

    // Direct pruneOrphanTrackpointBlobs with graceMs=0 removes fresh orphan immediately
    const prunedCount = pruneOrphanTrackpointBlobs(hub.db, 0, Date.now() + 1000);
    assert.equal(prunedCount, 1);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P2-4 & P2-7: exportedAt dedup, consistent storedSha256, and two-pass ref-before-inline hydration', async () => {
  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p24-secret',
  });
  const authHeaders = {
    Authorization: 'Bearer p24-secret',
    'Content-Type': 'application/json',
  };

  const sharedPoints = [
    { seq: 0, timestampMs: 1700050000000, lat: 37.7749, lon: -122.4194, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700050001000, lat: 37.775, lon: -122.4193, cumDistanceM: 14.5 },
  ];
  const sharedHash = computeTrackpointsHash(sharedPoints);

  try {
    const { url } = await hub.listen();

    // P2-7: Activity A references sharedHash BEFORE Activity B supplies inline points -> succeeds!
    const snap1 = {
      backupVersion: '1.0.0',
      exportedAt: '2026-01-01T00:00:00.000Z',
      data: {
        plans: [],
        activities: [
          { id: 'act-ref-first', trackpointsHash: sharedHash, trackpointCount: 2 },
          { id: 'act-inline-second', trackpointsHash: sharedHash, trackpoints: sharedPoints },
        ],
        prs: [],
        shoes: [],
      },
    };
    const put1Raw = JSON.stringify(snap1);
    const put1 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '0' },
      body: put1Raw,
    });
    assert.equal(put1.status, 200);
    const put1Json = await put1.json();
    assert.equal(put1Json.revision, 1);
    assert.equal(put1Json.sha256, crypto.createHash('sha256').update(put1Raw, 'utf8').digest('hex'));

    // Verify Activity A was hydrated with full trackpoints
    const fullGet = await fetch(`${url}/api/sync/snapshot`, {
      headers: { Authorization: 'Bearer p24-secret' },
    });
    assert.equal(fullGet.status, 200);
    const fullGetText = await fullGet.text();
    const fullGetJson = JSON.parse(fullGetText);
    assert.equal(put1Json.canonicalSha256, computeCanonicalSnapshotSha256(fullGetJson));
    assert.deepEqual(fullGetJson.data.activities[0].trackpoints, sharedPoints);
    assert.deepEqual(fullGetJson.data.activities[1].trackpoints, sharedPoints);
    assert.equal(fullGet.headers.get('x-openrunner-stored-sha256'), put1Json.storedSha256);
    assert.equal(
      fullGet.headers.get('x-openrunner-sha256'),
      crypto.createHash('sha256').update(fullGetText, 'utf8').digest('hex'),
    );

    // P2-4: Same data with a different exportedAt deduplicates (unchanged: true, rev stays 1)
    const snap2SlimDiffTime = {
      backupVersion: '1.0.0',
      exportedAt: '2026-12-31T23:59:59.000Z',
      data: {
        plans: [],
        activities: [
          { id: 'act-ref-first', trackpointsHash: sharedHash, trackpointCount: 2 },
          { id: 'act-inline-second', trackpointsHash: sharedHash, trackpointCount: 2 },
        ],
        prs: [],
        shoes: [],
      },
    };
    const put2Raw = JSON.stringify(snap2SlimDiffTime);
    const put2 = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { ...authHeaders, 'X-OpenRunner-Expected-Revision': '1' },
      body: put2Raw,
    });
    assert.equal(put2.status, 200);
    const put2Json = await put2.json();
    assert.equal(put2Json.unchanged, true);
    assert.equal(put2Json.revision, 1);
    assert.equal(put2Json.storedSha256, put1Json.storedSha256);
    assert.equal(put2Json.canonicalSha256, put1Json.canonicalSha256);
    assert.equal(put2Json.sha256, crypto.createHash('sha256').update(put2Raw, 'utf8').digest('hex'));

    // Slim GET returns consistent X-OpenRunner-Stored-Sha256 while X-OpenRunner-Sha256 matches wire bytes
    const slimGet = await fetch(`${url}/api/sync/snapshot?slim=1`, {
      headers: { Authorization: 'Bearer p24-secret' },
    });
    const slimGetText = await slimGet.text();
    assert.equal(slimGet.headers.get('x-openrunner-stored-sha256'), put1Json.storedSha256);
    assert.equal(
      slimGet.headers.get('x-openrunner-sha256'),
      crypto.createHash('sha256').update(slimGetText, 'utf8').digest('hex'),
    );

    const status = await (
      await fetch(`${url}/api/sync/status`, { headers: { Authorization: 'Bearer p24-secret' } })
    ).json();
    assert.equal(status.revision, 1);
    assert.equal(status.sha256, put1Json.storedSha256);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub v2 P0-4 & P2-2: slim-at-rest storage, .iterate() GC, canonical hash parity, and GET ?slim=1 fast path', async () => {
  const dirs = makeTempDirs();
  const serverSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/server.mjs'),
    'utf8',
  );
  assert.ok(
    serverSrc.includes("db.prepare('SELECT payload_json FROM sync_snapshots').iterate()") &&
      !serverSrc.includes("db.prepare('SELECT payload_json FROM sync_snapshots').all()"),
    'pruneOrphanTrackpointBlobs must stream snapshots via .iterate() cursor',
  );

  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p04-secret',
  });
  const pts = [
    { seq: 0, timestampMs: 1700090000000, lat: 37.77, lon: -122.41, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700090001000, lat: 37.7701, lon: -122.4101, cumDistanceM: 15 },
  ];
  const hash = computeTrackpointsHash(pts);

  // Canonical SHA parity between full inline and slim hash-ref snapshots
  const fullSnap = {
    backupVersion: '1.0.0',
    exportedAt: '2026-01-01T00:00:00.000Z',
    data: { plans: [], activities: [{ id: 'a1', trackpoints: pts }], prs: [], shoes: [] },
  };
  const slimSnap = {
    backupVersion: '1.0.0',
    exportedAt: '2026-09-09T09:09:09.000Z',
    data: {
      plans: [],
      activities: [{ id: 'a1', trackpointsHash: hash, trackpointCount: pts.length }],
      prs: [],
      shoes: [],
    },
  };
  assert.equal(computeCanonicalSnapshotSha256(fullSnap), computeCanonicalSnapshotSha256(slimSnap));

  try {
    const { url } = await hub.listen();
    const put = await fetch(`${url}/api/sync/snapshot`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer p04-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify(fullSnap),
    });
    assert.equal(put.status, 200);
    const putJson = await put.json();

    // Verify stored row in SQLite is slim-at-rest (no inline trackpoints)
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dirs.dataDir, 'openrunner-sync.db'), { readOnly: true });
    try {
      const row = db.prepare('SELECT payload_json, sha256 FROM sync_snapshots WHERE revision = 1').get();
      const stored = JSON.parse(row.payload_json);
      assert.equal(stored.data.activities[0].trackpoints, undefined);
      assert.equal(stored.data.activities[0].trackpointsHash, hash);
      assert.equal(stored.data.activities[0].trackpointCount, pts.length);

      // P2-2: GET ?slim=1 fast path returns exact stored JSON & sha256 without re-serialization
      const slimGet = await fetch(`${url}/api/sync/snapshot?slim=1`, {
        headers: { Authorization: 'Bearer p04-secret' },
      });
      assert.equal(slimGet.status, 200);
      const slimText = await slimGet.text();
      assert.equal(slimText, row.payload_json);
      assert.equal(slimGet.headers.get('x-openrunner-sha256'), row.sha256);
      assert.equal(slimGet.headers.get('x-openrunner-stored-sha256'), putJson.storedSha256);
    } finally {
      db.close();
    }
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub P0-5: /v1/* falls back to syncToken auth, supports llmProxyPublic, and enforces maxLlmBodyBytes on /v1/* & /gemini/*', async () => {
  const seenHeaders = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seenHeaders.push({ url: req.url, auth: req.headers.authorization ?? null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, bytes: Buffer.concat(chunks).length }));
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

  const dirs1 = makeTempDirs();
  const hubAuth = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs1.dataDir,
    webDir: dirs1.webDir,
    downloadsDir: dirs1.downloadsDir,
    syncToken: 'hub-sync-secret',
    llmUpstream: upstreamUrl,
    geminiUpstream: upstreamUrl,
    geminiApiKey: 'gem-key',
    maxLlmBodyBytes: 64,
  });

  const dirs2 = makeTempDirs();
  const hubPublic = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs2.dataDir,
    webDir: dirs2.webDir,
    downloadsDir: dirs2.downloadsDir,
    syncToken: 'hub-sync-secret',
    llmUpstream: upstreamUrl,
    llmProxyPublic: true,
    maxLlmBodyBytes: 64,
  });

  try {
    const { url: authUrl } = await hubAuth.listen();
    const { url: publicUrl } = await hubPublic.listen();

    // 1. /v1/* rejects unauthenticated request when syncToken is set and llmApiKey is empty
    const unauth = await fetch(`${authUrl}/v1/models`);
    assert.equal(unauth.status, 401);

    // 2. /v1/* accepts syncToken and strips Authorization header upstream
    const authed = await fetch(`${authUrl}/v1/models`, {
      headers: { Authorization: 'Bearer hub-sync-secret' },
    });
    assert.equal(authed.status, 200);
    assert.equal(seenHeaders[seenHeaders.length - 1].auth, null);

    // 3. /v1/* returns 413 over maxLlmBodyBytes
    const bigBody = JSON.stringify({ prompt: 'x'.repeat(200) });
    const llm413 = await fetch(`${authUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer hub-sync-secret',
        'Content-Type': 'application/json',
      },
      body: bigBody,
    });
    assert.equal(llm413.status, 413);

    // 4. /gemini/* returns 413 over maxLlmBodyBytes
    const gem413 = await fetch(`${authUrl}/gemini/v1beta/models/x:generateContent`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer hub-sync-secret',
        'Content-Type': 'application/json',
      },
      body: bigBody,
    });
    assert.equal(gem413.status, 413);

    // 5. llmProxyPublic: true allows unauthenticated /v1/*
    const pubRes = await fetch(`${publicUrl}/v1/models`);
    assert.equal(pubRes.status, 200);
  } finally {
    await hubAuth.close();
    await hubPublic.close();
    await new Promise((resolve) => upstream.close(resolve));
    cleanupTempDir(dirs1.root);
    cleanupTempDir(dirs2.root);
  }
});

test('Sync Hub P1-1: computeTrackpointsHash canonicalizes missing/false isPaused identically', async () => {
  const ptsUndefined = [
    { seq: 0, timestampMs: 1700000000000, lat: 37.7749, lon: -122.4194, elevationM: 12, cumDistanceM: 0 },
    { seq: 1, timestampMs: 1700000001000, lat: 37.775, lon: -122.4193, elevationM: 12.2, cumDistanceM: 10 },
  ];
  const ptsFalse = ptsUndefined.map((p) => ({ ...p, isPaused: false }));
  const ptsTrue = ptsUndefined.map((p, idx) => ({ ...p, isPaused: idx === 1 }));

  const hashUndefined = computeTrackpointsHash(ptsUndefined);
  const hashFalse = computeTrackpointsHash(ptsFalse);
  const hashTrue = computeTrackpointsHash(ptsTrue);

  assert.equal(hashUndefined, hashFalse);
  assert.notEqual(hashUndefined, hashTrue);

  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p11-secret',
  });

  try {
    const { url } = await hub.listen();
    const res = await fetch(`${url}/api/sync/trackpoints/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer p11-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        blobs: [{ hash: hashFalse, activityId: 'act-p11', points: ptsUndefined }],
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.stored, 1);
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

test('Sync Hub P2-3: proxy rejects GET/HEAD with body headers and cleans up streaming POST on upstream failure', async () => {
  let upstreamHits = 0;
  const upstream = http.createServer((req, res) => {
    upstreamHits += 1;
    // Destroy the upstream socket immediately on POST to simulate failure mid-upload/backpressure.
    if (req.method === 'POST') {
      req.once('data', () => {
        req.socket.destroy();
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const upstreamPort = await listenOnSafePort(upstream, '127.0.0.1');
  const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

  const dirs = makeTempDirs();
  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
    syncToken: 'p23-secret',
    llmUpstream: upstreamUrl,
    geminiUpstream: upstreamUrl,
    geminiApiKey: 'gem-p23',
    maxLlmBodyBytes: 8 * 1024 * 1024,
  });

  const rawRequest = (port, { method, path, headers, bodyChunks = [] }) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          method,
          path,
          headers,
          timeout: 4000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('rawRequest timed out'));
      });
      req.on('error', reject);
      for (const chunk of bodyChunks) {
        req.write(chunk);
      }
      if (bodyChunks.length === 0) {
        req.end();
      }
    });

  try {
    const { url } = await hub.listen();
    const hubPort = Number(new URL(url).port);

    // 1. GET/HEAD with Content-Length > 0 rejected with 400 without hitting upstream
    const getWithCl = await rawRequest(hubPort, {
      method: 'GET',
      path: '/v1/models',
      headers: {
        Authorization: 'Bearer p23-secret',
        'Content-Length': '5',
      },
      bodyChunks: ['hello'],
    });
    assert.equal(getWithCl.statusCode, 400);

    const headWithCl = await rawRequest(hubPort, {
      method: 'HEAD',
      path: '/gemini/v1beta/models',
      headers: {
        Authorization: 'Bearer p23-secret',
        'Content-Length': '5',
      },
      bodyChunks: ['hello'],
    });
    assert.equal(headWithCl.statusCode, 400);

    // 2. GET with Transfer-Encoding: chunked rejected with 400 without hitting upstream
    const getWithTe = await rawRequest(hubPort, {
      method: 'GET',
      path: '/v1/models',
      headers: {
        Authorization: 'Bearer p23-secret',
        'Transfer-Encoding': 'chunked',
      },
    });
    assert.equal(getWithTe.statusCode, 400);
    assert.equal(upstreamHits, 0);

    // 3. Streaming POST where upstream drops mid-upload must return 502 promptly (never hang)
    const bigChunk = Buffer.alloc(128 * 1024, 'a');
    const postRes = await rawRequest(hubPort, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: {
        Authorization: 'Bearer p23-secret',
        'Content-Type': 'application/json',
        'Content-Length': String(bigChunk.length * 8),
      },
      bodyChunks: [bigChunk, bigChunk],
    }).catch((err) => ({ statusCode: 0, error: err.code || err.message }));
    assert.ok(
      postRes.statusCode === 502 || postRes.error === 'ECONNRESET' || postRes.error === 'EPIPE',
      `Expected prompt 502 or socket close, got: ${JSON.stringify(postRes)}`,
    );
    assert.ok(upstreamHits >= 1);
  } finally {
    await hub.close();
    await new Promise((resolve) => upstream.close(resolve));
    cleanupTempDir(dirs.root);
  }
});

test('APK downloads and /health sort newest semver first with Latest badge on first entry', async () => {
  const dirs = makeTempDirs();
  const filenames = [
    'openRunner-v0.1.35-release.apk',
    'openRunner-v1.2.1-release.apk',
    'openRunner-v1.2.2-release.apk',
    'openRunner-v1.10.0-release.apk',
  ];
  const expectedOrder = [
    'openRunner-v1.10.0-release.apk',
    'openRunner-v1.2.2-release.apk',
    'openRunner-v1.2.1-release.apk',
    'openRunner-v0.1.35-release.apk',
  ];

  // Deliberately give the OLDEST semver the NEWEST mtime to verify semver takes precedence
  const baseTimeSec = Math.floor(Date.now() / 1000) - 3600;
  filenames.forEach((name, idx) => {
    const filePath = path.join(dirs.downloadsDir, name);
    fs.writeFileSync(filePath, `APK-${name}`);
    const mtime = baseTimeSec + (filenames.length - idx) * 60;
    fs.utimesSync(filePath, mtime, mtime);
  });

  const hub = createOpenRunnerHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirs.dataDir,
    webDir: dirs.webDir,
    downloadsDir: dirs.downloadsDir,
  });

  try {
    const { url } = await hub.listen();

    // /health apkFiles sorted strictly newest-first by semver
    const healthRes = await fetch(`${url}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.deepEqual(healthJson.apkFiles, expectedOrder);

    // GET /downloads/ HTML lists APKs in strict newest-first order with Latest badge only on first entry
    const listRes = await fetch(`${url}/downloads/`);
    assert.equal(listRes.status, 200);
    const html = await listRes.text();

    const positions = expectedOrder.map((name) => {
      const idx = html.indexOf(`download="${name}"`);
      assert.ok(idx >= 0, `Expected ${name} link in /downloads/ HTML`);
      return idx;
    });
    for (let i = 1; i < positions.length; i += 1) {
      assert.ok(
        positions[i - 1] < positions[i],
        `Expected ${expectedOrder[i - 1]} before ${expectedOrder[i]} in /downloads/ HTML`,
      );
    }

    const badgeMatches = html.match(/<span class="badge">Latest<\/span>/g) ?? [];
    assert.equal(badgeMatches.length, 1, 'Expected exactly one Latest badge');

    const firstCardStart = html.indexOf('<li class="card">');
    const secondCardStart = html.indexOf('<li class="card">', firstCardStart + 1);
    const firstCardHtml = html.slice(firstCardStart, secondCardStart);
    assert.ok(
      firstCardHtml.includes('openRunner-v1.10.0-release.apk'),
      'First card should be openRunner-v1.10.0-release.apk',
    );
    assert.ok(
      firstCardHtml.includes('<span class="badge">Latest</span>'),
      'First card should carry Latest badge',
    );
  } finally {
    await hub.close();
    cleanupTempDir(dirs.root);
  }
});

