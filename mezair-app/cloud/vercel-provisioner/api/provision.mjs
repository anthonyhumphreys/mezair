import { Sandbox } from '@vercel/sandbox';
import { serve } from '../provisioner.mjs';

// Run only in the customer's project. The SDK resolves deployment OIDC.
export default { fetch: (request) => serve(request, process.env, Sandbox) };
