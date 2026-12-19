import { readBoundedBody } from '../request-body';
import { isRecord } from '../rpc';
import { authenticateMcp, MCP_RESOURCE_METADATA, mcpResource } from './oauth';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_BODY_BYTES = 16 * 1024;
const privateHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const tools = [
  {
    name: 'job.list',
    description: 'List recent Mesh job statuses in the connected workspace.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'job.get',
    description: 'Read a Mesh job status by its ID in the connected workspace.',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string', minLength: 1, maxLength: 128 } },
      required: ['jobId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

type RequestId = string | number | null;

function failure(id: RequestId, code: number, message: string, status = 200): Response {
  return Response.json(
    { jsonrpc: '2.0', id, error: { code, message } },
    { status, headers: privateHeaders },
  );
}

function success(id: RequestId, result: object): Response {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: privateHeaders });
}

async function callTool(
  id: RequestId,
  params: Record<string, unknown>,
  env: Env,
  grant: { accountId: string; workspaceId: string },
): Promise<Response> {
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) return failure(id, -32602, 'Invalid tool arguments');
  const { name } = params;
  if (name === 'job.list') {
    if (Object.keys(args).some((key) => key !== 'limit')) {
      return failure(id, -32602, 'Invalid job.list arguments');
    }
  } else if (name === 'job.get') {
    if (Object.keys(args).length !== 1 || typeof args.jobId !== 'string') {
      return failure(id, -32602, 'Invalid job.get arguments');
    }
  } else {
    return failure(id, -32602, 'Unknown tool');
  }

  try {
    const account = env.ACCOUNT.get(env.ACCOUNT.idFromName(grant.accountId));
    const response = await account.fetch('https://internal.mezair/internal/mcp/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...grant, name, args }),
    });
    if (response.status === 400) return failure(id, -32602, 'Invalid tool arguments');
    if (response.status === 403 || response.status === 404) {
      return success(id, {
        isError: true,
        content: [{ type: 'text', text: 'Job status is unavailable in this workspace.' }],
      });
    }
    if (response.ok) {
      return success(id, {
        content: [{ type: 'text', text: JSON.stringify(await response.json()) }],
      });
    }
  } catch {
    // Keep internal storage and binding errors out of the connector response.
  }
  return failure(id, -32603, 'Job status temporarily unavailable');
}

export async function handleMeshMcp(request: Request, env: Env): Promise<Response> {
  const resource = mcpResource(env);
  if (resource === null || request.url !== resource.href) {
    return new Response(null, { status: 404, headers: privateHeaders });
  }
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== resource.origin) {
    return new Response(null, { status: 403, headers: privateHeaders });
  }
  const grant = await authenticateMcp(request, env);
  if (grant === null) {
    return new Response(null, {
      status: 401,
      headers: {
        ...privateHeaders,
        'www-authenticate': `Bearer resource_metadata="${new URL(MCP_RESOURCE_METADATA, resource)}", scope="jobs:read"`,
      },
    });
  }
  if (request.method !== 'POST') {
    return new Response(null, {
      status: 405,
      headers: { ...privateHeaders, allow: 'POST' },
    });
  }
  const version = request.headers.get('mcp-protocol-version');
  if (version !== null && !PROTOCOL_VERSIONS.includes(version)) {
    return failure(null, -32600, 'Unsupported MCP protocol version', 400);
  }
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') {
    return failure(null, -32600, 'Expected application/json', 415);
  }
  const body = await readBoundedBody(request, MAX_BODY_BYTES);
  if (body === null) return failure(null, -32600, 'Request body too large', 413);
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return failure(null, -32700, 'Invalid JSON', 400);
  }
  if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return failure(null, -32600, 'Invalid request', 400);
  }
  const { id, method } = message;
  if (id === undefined) {
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return new Response(null, { status: 202, headers: privateHeaders });
    }
    return failure(null, -32600, 'Unsupported notification', 400);
  }
  if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) {
    return failure(null, -32600, 'Invalid request ID', 400);
  }

  const params = message.params === undefined ? {} : message.params;
  if (!isRecord(params)) return failure(id, -32602, 'Invalid params');
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      if (typeof requested !== 'string') return failure(id, -32602, 'Invalid protocol version');
      return success(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mezair-mesh', version: '1.0.0' },
      });
    }
    case 'ping':
      return success(id, {});
    case 'tools/list':
      return success(id, { tools });
    case 'tools/call':
      return callTool(id, params, env, grant);
    default:
      return failure(id, -32601, 'Method not found');
  }
}
