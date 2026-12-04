import { DESCRIPTOR_VERSION, PROTOCOL } from '../cloud/contract/version.ts';

const configuredUrl = process.env.MEZAIR_PRODUCTION_HOSTED_BACKEND_URL?.trim();
if (!configuredUrl) throw new Error('MEZAIR_PRODUCTION_HOSTED_BACKEND_URL is required');

const baseUrl = new URL(configuredUrl);
if (baseUrl.protocol !== 'https:' || baseUrl.username || baseUrl.password) {
  throw new Error('The production backend URL must use HTTPS and omit credentials');
}
if (!baseUrl.pathname.endsWith('/')) baseUrl.pathname += '/';

const response = await fetch(new URL('.well-known/mezair-backend', baseUrl), {
  redirect: 'error',
  signal: AbortSignal.timeout(15_000),
});
if (!response.ok) {
  throw new Error('Production backend discovery returned HTTP ' + response.status);
}
const descriptor = await response.json();
if (
  descriptor?.descriptorVersion !== DESCRIPTOR_VERSION ||
  !Array.isArray(descriptor.protocols) ||
  !descriptor.protocols.includes(PROTOCOL)
) {
  throw new Error('Deploy the production backend with ' + PROTOCOL + ' before publishing Desktop');
}
console.log('Verified the production backend advertises ' + PROTOCOL);
