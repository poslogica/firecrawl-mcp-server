/**
 * A self-hosted firecrawl/firecrawl API serves scrape, search, map, crawl,
 * parse and the MCP-side per-call tools. It has none of the Firecrawl cloud
 * services: Alexandria data providers, monitors, the research agent, hosted
 * browser sessions, the cloud feedback store, credit billing and cloud jobs.
 *
 * Requests are still attempted, because a configured FIRECRAWL_API_URL may
 * also be a proxy in front of the cloud. When the API refuses with its own
 * "not a Firecrawl API endpoint" 404, or with a 400 naming `alexandria` as an
 * unrecognized key, the refusal is replaced with what the local API can do
 * instead.
 */
import { UserError } from './mcp/runtime.js';
import { isFirecrawlCloudApiUrl } from './tool-helpers.js';

const CLOUD_ONLY_PATHS: Array<{
  match: RegExp;
  feature: string;
  local: string;
}> = [
  {
    match: /^\/v2\/agent\b/,
    feature: 'the hosted Firecrawl research agent',
    local:
      'Run firecrawl_search and firecrawl_scrape (or firecrawl_job_create with search/scrape/pipe ops) and assemble the answer yourself.',
  },
  {
    match: /^\/v2\/monitor\b/,
    feature: 'Firecrawl monitors (the cloud service runs the scheduled checks)',
    local:
      'Call firecrawl_scrape or firecrawl_crawl when you need a check, and schedule repeats with your own cron or scheduler.',
  },
  {
    match: /^\/v2\/scrape\/[^/]+\/interact\b/,
    feature: 'the hosted browser-interaction service',
    local:
      'Use firecrawl_scrape with browser actions instead; this instance runs them in its own Playwright service.',
  },
  {
    match: /^\/v2\/search\/developer\b/,
    feature: 'the hosted Developer Index',
    local:
      'Use firecrawl_search with categories: ["developer"] (a website filter over ordinary web results) and firecrawl_scrape.',
  },
  {
    match: /^\/v2\/search\/gov\b/,
    feature: 'the hosted Government Index',
    local:
      'Use firecrawl_search with categories: ["gov"] and firecrawl_scrape of the primary sources.',
  },
  {
    match: /^\/v2\/search\/research\b/,
    feature: 'the hosted Research Index',
    local:
      'Use firecrawl_search (for example with categories: ["research"]) and firecrawl_scrape of the paper pages.',
  },
  {
    match: /^\/v2\/feedback\b|^\/v2\/search\/[^/]+\/feedback\b/,
    feature: 'the cloud feedback store',
    local: 'This instance records no feedback; nothing was stored.',
  },
  {
    match: /^\/v2\/jobs\b/,
    feature: 'the cloud job service (batch handles, exports and scheduling)',
    local:
      'Call firecrawl_scrape, firecrawl_search, firecrawl_map or firecrawl_crawl directly instead.',
  },
  {
    match: /^\/v2\/team\//,
    feature: 'the cloud team-billing API',
    local: 'A self-hosted instance is unmetered, so there is no balance to report.',
  },
  {
    match: /^\/v2\/extract\b/,
    feature: 'the hosted extract service',
    local: 'Use firecrawl_scrape once per known URL.',
  },
  {
    match: /^\/exchange\//,
    feature: 'the hosted tool-discovery exchange',
    local:
      'Call firecrawl_search or firecrawl_scrape directly; discovery is a cloud index this instance does not serve.',
  },
];

const ALEXANDRIA: { feature: string; local: string } = {
  feature:
    'the Alexandria data-provider library (jobs, people and companies, shopping, provider discovery and team skills)',
  local: 'Use firecrawl_search and firecrawl_scrape on the pages you need instead.',
};

const NOT_A_ROUTE_RE =
  // Any path, not only /v2: a hidden tool such as firecrawl_find_tools calls
  // /exchange/discover, whose 404 the old /v2-anchored pattern never matched.
  /^[A-Z]+\s+(\/\S+)\s+is not a Firecrawl API endpoint/;

/** What a refused request carries, in the shapes the three request paths produce. */
export interface RefusalDetails {
  status?: unknown;
  code?: unknown;
  /** The API's own error text, such as "GET /v2/monitor is not a Firecrawl API endpoint." */
  errorText?: unknown;
  /** The API's validation details, in which a refused `alexandria` body field is named. */
  details?: unknown;
}

function errorTexts(refused: RefusalDetails): string[] {
  return (Array.isArray(refused.errorText) ? refused.errorText : [refused.errorText])
    .filter((text): text is string => typeof text === 'string');
}

function refusalFor(refused: RefusalDetails): { feature: string; local: string } | undefined {
  const status = refused.status;
  if (status === 404) {
    // The API's own error names the route; an axios message does not, so each
    // text is matched separately.
    for (const text of errorTexts(refused)) {
      const route = NOT_A_ROUTE_RE.exec(text);
      if (route) return CLOUD_ONLY_PATHS.find(({ match }) => match.test(route[1]));
    }
  }
  if (status === 400 && Array.isArray(refused.details)) {
    const refusedAlexandria = refused.details.some((detail) => {
      const keys = (detail as { keys?: unknown } | undefined)?.keys;
      return Array.isArray(keys) && keys.includes('alexandria');
    });
    if (refusedAlexandria) return ALEXANDRIA;
  }
  return undefined;
}

/**
 * The clearer error for a cloud-only request a self-hosted API refused, or
 * undefined when the URL is the cloud, the response is not that refusal, or
 * the status belongs to an ordinary failure.
 */
export function selfHostedRefusalFor(
  refused: RefusalDetails,
  apiUrl: string | undefined
): (Error & { extras?: Record<string, unknown> }) | undefined {
  if (!apiUrl || isFirecrawlCloudApiUrl(apiUrl)) return undefined;
  const refusal = refusalFor(refused);
  if (!refusal) return undefined;
  const text =
    `This self-hosted Firecrawl API does not provide ${refusal.feature}. ${refusal.local} ` +
    `FIRECRAWL_API_URL is ${apiUrl}. Nothing was charged.`;
  return new UserError(text, {
    success: false,
    code: 'self_hosted_unsupported',
    error: { code: 'self_hosted_unsupported', message: text },
  });
}

/** The same refusal, from an SDK or axios error. */
export function selfHostedRefusalFromError(
  error: unknown,
  apiUrl: string | undefined
): (Error & { extras?: Record<string, unknown> }) | undefined {
  if (!apiUrl || isFirecrawlCloudApiUrl(apiUrl)) return undefined;
  const candidate = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    details?: unknown;
    response?: { status?: unknown; data?: unknown };
  };
  const body = (candidate?.response?.data ?? {}) as {
    code?: unknown;
    error?: unknown;
    details?: unknown;
  };
  return selfHostedRefusalFor(
    {
      status: candidate?.status ?? candidate?.response?.status,
      // The API's own code names the failure; a transport code (ERR_BAD_RESPONSE)
      // does not.
      code: body.code ?? candidate?.code,
      errorText: [candidate?.message, body.error],
      details: candidate?.details ?? body.details,
    },
    apiUrl
  );
}

/** Translate cloud-only refusals on every SDK HTTP call, leaving other errors alone. */
export function translateSelfHostedRefusals(
  client: unknown,
  apiUrl: string
): void {
  const http = (client as { http?: Record<string, unknown> } | undefined)?.http;
  if (!http) return;
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const original = http[method];
    if (typeof original !== 'function') continue;
    http[method] = function (this: unknown, ...args: unknown[]) {
      return Promise.resolve()
        .then(() => (original as (...a: unknown[]) => unknown).apply(this, args))
        .catch((error: unknown) => {
          throw selfHostedRefusalFromError(error, apiUrl) ?? error;
        });
    };
  }
}
