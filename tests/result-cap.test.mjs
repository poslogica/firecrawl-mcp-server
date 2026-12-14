import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { startStdio } from './helpers/exchange-mcp.mjs';

// A self-hosted API whose scrape payload is deliberately large, to exercise the
// model-facing result cap (FIRECRAWL_MCP_MAX_RESULT_BYTES).
async function startBigScrapeApi(t, { markdownBytes }) {
  const markdown = 'A'.repeat(markdownBytes);
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ url: req.url, body });
      if (req.url.startsWith('/v2/scrape')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              markdown,
              metadata: { sourceURL: 'https://example.com', statusCode: 200, title: 'Example' },
            },
          })
        );
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'not found' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

function textOf(result) {
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

test('caps a large scrape result and says so', async (t) => {
  const api = await startBigScrapeApi(t, { markdownBytes: 20_000 });
  const { client } = await startStdio(t, {
    CLOUD_SERVICE: 'false',
    FIRECRAWL_API_KEY: 'fc-cap-test',
    FIRECRAWL_API_URL: api.url,
    FIRECRAWL_MCP_MAX_RESULT_BYTES: '2000',
  });

  const result = await client.request('tools/call', {
    name: 'firecrawl_scrape',
    arguments: { url: 'https://example.com', formats: ['markdown'] },
  });

  assert.notEqual(result.isError, true, JSON.stringify(result));
  const text = textOf(result);
  assert.ok(text.includes('result truncated'), `missing truncation marker: ${text.slice(-300)}`);
  assert.ok(text.includes('2000-byte cap'), text.slice(-300));
  assert.ok(
    Buffer.byteLength(text, 'utf8') < 20_000,
    `result should be capped, got ${Buffer.byteLength(text, 'utf8')} bytes`
  );
});

test('is off by default, so results stay byte for byte', async (t) => {
  const api = await startBigScrapeApi(t, { markdownBytes: 20_000 });
  const { client } = await startStdio(t, {
    CLOUD_SERVICE: 'false',
    FIRECRAWL_API_KEY: 'fc-cap-test',
    FIRECRAWL_API_URL: api.url,
  });

  const result = await client.request('tools/call', {
    name: 'firecrawl_scrape',
    arguments: { url: 'https://example.com', formats: ['markdown'] },
  });

  assert.notEqual(result.isError, true, JSON.stringify(result));
  const text = textOf(result);
  assert.ok(!text.includes('result truncated'), 'the cap must be opt-in');
  assert.ok(text.includes('A'.repeat(19_000)));
});

test('leaves a small result untouched', async (t) => {
  const api = await startBigScrapeApi(t, { markdownBytes: 200 });
  const { client } = await startStdio(t, {
    CLOUD_SERVICE: 'false',
    FIRECRAWL_API_KEY: 'fc-cap-test',
    FIRECRAWL_API_URL: api.url,
    FIRECRAWL_MCP_MAX_RESULT_BYTES: '2000',
  });

  const result = await client.request('tools/call', {
    name: 'firecrawl_scrape',
    arguments: { url: 'https://example.com', formats: ['markdown'] },
  });

  assert.notEqual(result.isError, true, JSON.stringify(result));
  const text = textOf(result);
  assert.ok(!text.includes('result truncated'));
  assert.ok(text.includes('A'.repeat(50)));
});

test('the cap can be disabled with 0', async (t) => {
  const api = await startBigScrapeApi(t, { markdownBytes: 5000 });
  const { client } = await startStdio(t, {
    CLOUD_SERVICE: 'false',
    FIRECRAWL_API_KEY: 'fc-cap-test',
    FIRECRAWL_API_URL: api.url,
    FIRECRAWL_MCP_MAX_RESULT_BYTES: '0',
  });

  const result = await client.request('tools/call', {
    name: 'firecrawl_scrape',
    arguments: { url: 'https://example.com', formats: ['markdown'] },
  });

  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.ok(!textOf(result).includes('result truncated'));
});
