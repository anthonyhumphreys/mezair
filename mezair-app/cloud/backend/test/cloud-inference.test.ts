import { describe, expect, it, vi } from 'vitest';
import {
  dispatchIncluded,
  includedBody,
  MAX_INCLUDED_OUTPUT,
  MAX_INCLUDED_BYTES,
} from '../src/hosted/cloud-inference';
import { cloudAgentPlan } from '../src/hosted/cloud-agent-plan';
import { managedPolicy } from '../src/hosted/cloud-agent-usage';
import { env } from 'cloudflare:test';

const input = {
  model: 'test-model',
  stream: true,
  input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
};
describe('private inference', () => {
  it('requires a complete private plan and refuses wildcards, malformed prices and unknown routes', () => {
    expect(cloudAgentPlan(env)).toBeNull();
    const configured = {
      ...env,
      STRIPE_PRICE_CLOUD_AGENTS_MONTHLY: 'price_test',
      CLOUD_AGENTS_COMPUTE_SECONDS: '1800',
      CLOUD_AGENTS_INCLUDED_REQUESTS: '0',
      CLOUD_AGENTS_MONTHLY_PENCE: '99',
      CLOUD_AGENTS_ROUTES: 'codex-account',
      CLOUD_AGENTS_ALLOWED_HOSTS: 'test.example.com',
      MEZAIR_PUBLIC_API_URL: 'https://test.example.com/',
    };
    expect(managedPolicy(configured)?.routes).toEqual(['codex-account']);
    expect(
      managedPolicy({ ...configured, MEZAIR_PUBLIC_API_URL: 'https://off.example.com' }),
    ).toBeNull();
    expect(cloudAgentPlan(configured)?.includedRequests).toBe(0);
    expect(cloudAgentPlan({ ...configured, CLOUD_AGENTS_INCLUDED_REQUESTS: '42' })).toBeNull();
    expect(cloudAgentPlan({ ...configured, CLOUD_AGENTS_MONTHLY_PENCE: '1.5' })).toBeNull();
    expect(managedPolicy({ ...configured, CLOUD_AGENTS_ALLOWED_HOSTS: '*' })).toBeNull();
    expect(managedPolicy({ ...configured, CLOUD_AGENTS_ROUTES: 'devin' })).toBeNull();
    const terminal = { ...configured, CLOUD_AGENTS_ROUTES: 'claude-terminal' };
    expect(managedPolicy(terminal)).toBeNull();
    expect(
      managedPolicy({ ...terminal, CLOUD_AGENTS_ROUTES: 'codex-account,claude-terminal' })?.routes,
    ).toEqual(['codex-account']);
    expect(
      managedPolicy({
        ...terminal,
        CLOUD_AGENTS_ALLOWED_HOSTS:
          'test.example.com,api.anthropic.com,platform.claude.com,claude.ai,claude.com',
      })?.routes,
    ).toEqual(['claude-terminal']);
  });
  it.each([
    { model: 'other' },
    { store: true },
    { background: true },
    { conversation: 'x' },
    { previous_response_id: 'resp_x' },
    { tools: [{ type: 'web_search' }] },
    { tools: [{ type: 'namespace', tools: [{ type: 'image_generation' }] }] },
    { input: [{ type: 'message', content: [{ type: 'input_file', file_id: 'f' }] }] },
    {
      input: [
        { type: 'message', content: [{ type: 'input_image', image_url: 'https://example.com' }] },
      ],
    },
    { input: 'a'.repeat(MAX_INCLUDED_BYTES) },
  ])('rejects unsupported request %#', (v) =>
    expect(() => includedBody({ ...input, ...v }, input.model)).toThrow(),
  );
  it('forces the model budget, no storage and only local tools', () => {
    const tools = [
      { type: 'function', name: 'exec_command' },
      { type: 'custom', name: 'apply_patch' },
    ];
    const body = JSON.parse(
      includedBody(
        {
          ...input,
          tools,
          service_tier: 'priority',
          max_output_tokens: 300000,
          prompt_cache_retention: '24h',
        },
        input.model,
      ),
    );
    expect(body).toMatchObject({
      tools,
      store: false,
      max_output_tokens: MAX_INCLUDED_OUTPUT,
      service_tier: 'default',
    });
    expect(body.prompt_cache_retention).toBeUndefined();
  });
  it('streams without retaining content and records terminal usage exactly once', async () => {
    const settle = vi.fn();
    const chunks = [
      'data: {"type":"response.output_text.delta","delta":"hello"}\n\ndata: {"type":"response.compl',
      'eted","response":{"usage":{"input_tokens":25,"output_tokens":2}}}\n\n',
    ];
    const upstream = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
              c.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream', 'x-secret': 'hidden' } },
        ),
    );
    const result = await dispatchIncluded('{}', 'fake-key', settle, upstream);
    expect(upstream).toHaveBeenCalledWith(
      'https://api.openai.com/v1/responses',
      expect.objectContaining({
        redirect: 'manual',
        headers: expect.objectContaining({ authorization: 'Bearer fake-key' }),
      }),
    );
    expect(result.headers.has('x-secret')).toBe(false);
    expect(await result.text()).toBe(chunks.join(''));
    expect(settle.mock.calls).toEqual([[{ state: 'completed', input: 25, output: 2 }]]);
  });
  it.each([
    [307, 'unknown'],
    [429, 'rejected'],
    [500, 'unknown'],
  ] as const)('redacts upstream failure %d', async (status, state) => {
    const settle = vi.fn();
    const res = await dispatchIncluded(
      '{}',
      'fake',
      settle,
      async () => new Response('secret', { status }),
    );
    expect(await res.text()).not.toContain('secret');
    expect(settle).toHaveBeenCalledWith({ state });
  });
  it('aborts the provider on client cancellation and retains the reservation', async () => {
    const settle = vi.fn();
    let signal: AbortSignal | null | undefined;
    const result = await dispatchIncluded('{}', 'fake', settle, async (_, req) => {
      signal = req?.signal;
      return new Response(new ReadableStream(), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    await result.body?.cancel();
    expect(signal?.aborted).toBe(true);
    expect(settle.mock.calls).toEqual([[{ state: 'unknown' }]]);
  });
});
