import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { startStdio, callExpectingError, toolText } from './helpers/exchange-mcp.mjs';

// A self-hosted firecrawl/firecrawl API serves /v2/scrape, /v2/search and
// /v2/map, and has none of the Firecrawl cloud services (Alexandria data
// providers, monitors, the research agent, the cloud feedback store, credit
// billing). Refusals are shaped exactly as the build answers them, so the
// server's translation is what is under test.
async function startSelfHostedApi(t, { refuseMaxAge = false } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ method: req.method, url: req.url, body });
    const reply = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const notARoute = () =>
      reply(404, {
        success: false,
        code: 'NOT_FOUND',
        error: `${req.method} ${req.url} is not a Firecrawl API endpoint.`,
        documentation_url: 'https://docs.firecrawl.dev/api-reference/introduction',
      });
    if (req.method === 'POST' && req.url === '/v2/scrape') {
      if ('alexandria' in body) {
        return reply(400, {
          success: false,
          code: 'BAD_REQUEST',
          error: 'Unrecognized key in body -- please review the v2 API documentation for request body changes',
          details: [
            {
              code: 'unrecognized_keys',
              keys: ['alexandria'],
              path: [],
              message: 'Unrecognized key: "alexandria"',
            },
          ],
        });
      }
      if (refuseMaxAge && 'maxAge' in body) {
        return reply(400, {
          success: false,
          code: 'BAD_REQUEST',
          error: 'Unrecognized key in body -- please review the v2 API documentation for request body changes',
          details: [
            {
              code: 'unrecognized_keys',
              keys: ['maxAge'],
              path: [],
              message: 'Unrecognized key: "maxAge"',
            },
          ],
        });
      }
      return reply(200, {
        success: true,
        data: {
          markdown: '# Example Domain',
          metadata: {
            title: 'Example Domain',
            sourceURL: 'https://example.com',
            url: 'https://example.com/',
            statusCode: 200,
          },
        },
      });
    }
    if (req.method === 'POST' && req.url === '/v2/search') {
      return reply(200, {
        success: true,
        data: {
          web: [
            {
              title: 'Example',
              url: 'https://example.com/',
              description: 'A result.',
            },
          ],
        },
      });
    }
    if (req.method === 'GET' && req.url === '/v2/scrape/example') {
      return reply(200, { success: true, data: {} });
    }
    return notARoute();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

async function startAgainst(t, api) {
  return startStdio(t, {
    CLOUD_SERVICE: 'false',
    FIRECRAWL_API_KEY: 'fc-self-hosted-test',
    FIRECRAWL_OAUTH_TOKEN: '',
    FIRECRAWL_API_URL: api.url,
  });
}

async function call(client, name, args = {}) {
  return client.request('tools/call', { name, arguments: args });
}

test('cloud-only tools explain the self-hosted instance instead of surfacing its 404/400', async (t) => {
  const api = await startSelfHostedApi(t);
  const { client } = await startAgainst(t, api);

  const cases = [
    ['jobs_search', { query: 'data engineer' }, /Alexandria data-provider library/],
    ['people_company_search', { entity: 'company', filters: { keywords: ['x'] } }, /Alexandria data-provider library/],
    ['shopping_search', { query: 'standing desk' }, /Alexandria data-provider library/],
    ['firecrawl_agent', { prompt: 'research example.com' }, /hosted Firecrawl research agent/],
    ['firecrawl_monitor_list', {}, /Firecrawl monitors/],
    ['firecrawl_developer_search', { query: 'x' }, /hosted Developer Index/],
    ['firecrawl_gov_search', { query: 'x' }, /hosted Government Index/],
    ['firecrawl_research_search_papers', { query: 'x' }, /hosted Research Index/],
  ];
  for (const [name, args, feature] of cases) {
    const result = await callExpectingError(client, { name, arguments: args });
    const text = result.content[0].text;
    assert.match(text, /This self-hosted Firecrawl API does not provide/, name);
    assert.match(text, feature, name);
    assert.match(text, /Nothing was charged/, name);
  }
  // The requests were sent and refused, not silently dropped.
  assert.ok(api.requests.length > 0);
});

test('credit usage answers that a self-hosted instance is unmetered after its billing route is refused', async (t) => {
  const api = await startSelfHostedApi(t);
  const { client } = await startAgainst(t, api);

  const current = toolText(await call(client, 'firecrawl_credit_usage', { view: 'current' }));
  assert.equal(current.success, true);
  assert.match(current.notice, /self-hosted and unmetered/);

  const historical = toolText(await call(client, 'firecrawl_credit_usage', { view: 'historical' }));
  assert.equal(historical.success, true);
  assert.match(historical.notice, /self-hosted and unmetered/);

  // The billing route is asked for, refused as absent, and reported as unmetered.
  assert.equal(api.requests.length, 2, JSON.stringify(api.requests));
  for (const { url } of api.requests) {
    assert.match(url, /^\/v2\/team\/credit-usage/);
  }
});

test('firecrawl_scrape drops maxAge when the self-hosted API refuses it, and keeps it out afterwards', async (t) => {
  const api = await startSelfHostedApi(t, { refuseMaxAge: true });
  const { client } = await startAgainst(t, api);

  const first = toolText(
    await call(client, 'firecrawl_scrape', {
      url: 'https://example.com',
      formats: ['markdown'],
      maxAge: 0,
    })
  );
  assert.match(first.markdown, /Example Domain/);
  assert.equal(api.requests.length, 2);
  assert.equal('maxAge' in api.requests[0].body, true);
  assert.equal('maxAge' in api.requests[1].body, false);

  const second = toolText(
    await call(client, 'firecrawl_scrape', {
      url: 'https://example.com',
      formats: ['markdown'],
      maxAge: 0,
    })
  );
  assert.match(second.markdown, /Example Domain/);
  assert.equal(api.requests.length, 3);
  assert.equal('maxAge' in api.requests[2].body, false);
});

test('supported tools still run against the self-hosted API', async (t) => {
  const api = await startSelfHostedApi(t);
  const { client } = await startAgainst(t, api);

  const search = toolText(await call(client, 'firecrawl_search', { query: 'example', limit: 1 }));
  assert.equal(search.data.web[0].url, 'https://example.com/');

  const scrape = toolText(
    await call(client, 'firecrawl_scrape', { url: 'https://example.com', formats: ['markdown'] })
  );
  assert.match(scrape.markdown, /Example Domain/);

  // Search may first send the cloud-only Alexandria source and retry without
  // it, so assert the requests are only the supported endpoints.
  assert.ok(api.requests.length >= 2);
  for (const { url } of api.requests) {
    assert.ok(['/v2/search', '/v2/scrape'].includes(url), url);
  }
});

test('a job that runs an alexandria op gets the self-hosted explanation', async (t) => {
  const api = await startSelfHostedApi(t);
  const { client } = await startAgainst(t, api);

  const result = await callExpectingError(client, {
    name: 'firecrawl_job_create',
    arguments: { ops: [{ op: 'alexandria', args: {} }] },
  });
  const text = result.content[0].text;
  assert.match(text, /cloud job service/i);
  assert.match(text, /Nothing was charged/);
  assert.ok(api.requests.length > 0, 'the op was attempted and refused');
});
