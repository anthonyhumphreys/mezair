import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  BACKEND_DIR,
  HostedDeployError,
  assertProductionSecretsAreFresh,
  createBackendSecretFingerprints,
  checkedFlags,
  cliArgs,
  mergeTargetVars,
  readBackendSecrets,
  readProvisionerToken,
  run,
  validateBackendSecrets,
  validateCheckoutSecrets,
  validateGeneratedConfig,
  validateManifest,
  validateStripeSecretMode,
  withSecretFiles,
} from './hosted-deploy.mjs';

const manifest = JSON.parse(
  readFileSync(new URL('../hosted-targets.example.json', import.meta.url), 'utf8'),
);
const staging = manifest.environments.staging;
const managedProvisionerStaging = {
  ...staging,
  managedProvisioner: true,
  provisionerName: 'mezair-sync-hosted-staging-provisioner',
  secrets: {
    ...staging.secrets,
    provisionerTokenFile: '.wrangler/mesh/mezair-sync-hosted-staging/managed-token',
  },
};
const paths = {
  config: '/tmp/staging/wrangler.jsonc',
  vars: '/tmp/staging/vars.json',
  connection: '/tmp/staging/connection.json',
  provisioner: '/tmp/staging/provisioner.jsonc',
};

test('the checked-in target example pins the new Mezair staging resources', () => {
  const selected = validateManifest(manifest, 'staging');
  assert.equal(selected.workerName, 'mezair-sync-hosted-staging');
  assert.equal(selected.accountId, '7c1db012bd0085196a554c440163a752');
  assert.equal(selected.databaseId, '0ff32654-73e7-49ea-b426-5196d50862d6');
  assert.equal(selected.managedProvisioner, false);
  assert.equal(selected.provisionerName, undefined);
  assert.equal(selected.workos.hostedClientId, 'client_01M6986W9HRXVYW0XEV61R7AHW');
});

test('production is blocked when its Cloudflare account is missing', () => {
  const incomplete = structuredClone(manifest);
  incomplete.environments.production.accountId = '';
  assert.throws(() => validateManifest(incomplete, 'production'), /production\.accountId/);
  assert.equal(manifest.environments.production.managedProvisioner, false);
});

test('the checked-in production target uses separate Mezair resources and WorkOS clients', () => {
  const production = validateManifest(manifest, 'production');
  assert.equal(production.workerName, 'mezair-sync-hosted-production');
  assert.equal(production.accountId, staging.accountId);
  assert.equal(production.databaseId, 'be145884-d4f8-4640-b0bd-086e1e106f20');
  assert.notEqual(production.workos.desktopClientId, staging.workos.desktopClientId);
  assert.notEqual(production.workos.hostedClientId, staging.workos.hostedClientId);
});

test('secret source selection accepts one JSON, dotenv, or explicit process source', () => {
  const configured = (secrets) => ({
    ...manifest,
    environments: { ...manifest.environments, staging: { ...staging, secrets } },
  });
  assert.equal(
    validateManifest(configured(staging.secrets), 'staging').workerName,
    staging.workerName,
  );
  assert.equal(
    validateManifest(configured({ backendEnvFile: '/tmp/staging.env' }), 'staging').workerName,
    staging.workerName,
  );
  assert.equal(
    validateManifest(configured({ backendEnv: 'process' }), 'staging').workerName,
    staging.workerName,
  );
  assert.throws(
    () =>
      validateManifest(
        configured({ ...staging.secrets, backendEnvFile: '/tmp/staging.env' }),
        'staging',
      ),
    /exactly one of backendFile, backendEnvFile, or backendEnv/,
  );
  assert.throws(
    () => validateManifest(configured({ backendEnv: true }), 'staging'),
    /backendEnv must be "process"/,
  );
});

test('dotenv sources require the selected deployment marker and expose only backend secrets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-env-secrets-test-'));
  const envPath = join(directory, 'staging.env');
  const token = 'p'.repeat(48);
  const contents = (deploymentEnvironment) =>
    `# Environment-specific hosted secrets\n\nMEZAIR_DEPLOYMENT_ENV=${deploymentEnvironment}\nHOSTED_SERVICE_KEYS='{"website":"${'s'.repeat(48)}"}'\nWORKOS_API_KEY=sk_test_workos_staging_unique\nWORKOS_WEBHOOK_SECRET=whsec_staging_unique_value\nMANAGED_PROVISIONER_TOKEN=${token}\nWEBSITE_SENTRY_AUTH_TOKEN=website-only-secret\n`;
  const targetManifest = {
    ...manifest,
    environments: {
      ...manifest.environments,
      staging: { ...staging, secrets: { backendEnvFile: envPath } },
    },
  };
  try {
    writeFileSync(envPath, contents('staging'));
    const target = validateManifest(targetManifest, 'staging');
    const secrets = readBackendSecrets(target, 'staging');
    assert.deepEqual(Object.keys(secrets).sort(), [
      'HOSTED_SERVICE_KEYS',
      'MANAGED_PROVISIONER_TOKEN',
      'WORKOS_API_KEY',
      'WORKOS_WEBHOOK_SECRET',
    ]);
    assert.equal(readProvisionerToken(target, 'staging'), token);
    assert.equal(secrets.WEBSITE_SENTRY_AUTH_TOKEN, undefined);

    writeFileSync(envPath, contents('production'));
    assert.throws(
      () => readBackendSecrets(target, 'staging'),
      /must set MEZAIR_DEPLOYMENT_ENV=staging/,
    );

    writeFileSync(envPath, 'not a dotenv assignment = secret-must-not-leak\n');
    assert.throws(
      () => readBackendSecrets(target, 'staging'),
      (error) =>
        error instanceof HostedDeployError &&
        /environment file is malformed/.test(error.message) &&
        !error.message.includes('secret-must-not-leak'),
    );

    writeFileSync(
      envPath,
      contents('staging').replace(
        'WORKOS_WEBHOOK_SECRET=whsec_staging_unique_value',
        'WORKOS_WEBHOOK_SECRET="whsec_sensitive\\"truncated-tail"',
      ),
    );
    assert.throws(
      () => readBackendSecrets(target, 'staging'),
      (error) =>
        error instanceof HostedDeployError &&
        /environment file is malformed/.test(error.message) &&
        !error.message.includes('whsec_sensitive'),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('process environment source requires its explicit matching deployment marker', () => {
  const target = validateManifest(
    {
      ...manifest,
      environments: {
        ...manifest.environments,
        staging: { ...staging, secrets: { backendEnv: 'process' } },
      },
    },
    'staging',
  );
  const previous = new Map(
    [
      'MEZAIR_DEPLOYMENT_ENV',
      'HOSTED_SERVICE_KEYS',
      'WORKOS_API_KEY',
      'WORKOS_WEBHOOK_SECRET',
      'MANAGED_PROVISIONER_TOKEN',
      'WEBSITE_SENTRY_AUTH_TOKEN',
    ].map((key) => [key, process.env[key]]),
  );
  try {
    Object.assign(process.env, {
      MEZAIR_DEPLOYMENT_ENV: 'staging',
      HOSTED_SERVICE_KEYS: JSON.stringify({ website: 's'.repeat(48) }),
      WORKOS_API_KEY: 'sk_test_process_workos_staging',
      WORKOS_WEBHOOK_SECRET: 'whsec_process_staging_unique',
      MANAGED_PROVISIONER_TOKEN: 'p'.repeat(48),
      WEBSITE_SENTRY_AUTH_TOKEN: 'website-only-secret',
    });
    const secrets = readBackendSecrets(target, 'staging');
    assert.equal(secrets.WORKOS_API_KEY, 'sk_test_process_workos_staging');
    assert.equal(secrets.WEBSITE_SENTRY_AUTH_TOKEN, undefined);
    process.env.MEZAIR_DEPLOYMENT_ENV = 'production';
    assert.throws(
      () => readBackendSecrets(target, 'staging'),
      /process environment must set MEZAIR_DEPLOYMENT_ENV=staging/,
    );
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('production rejects staging resource and either staging WorkOS client reuse', () => {
  const production = {
    ...managedProvisionerStaging,
    stage: 'production',
    workerName: 'mezair-sync-production',
    baseUrl: 'https://mezair-sync-production.example.workers.dev',
    artifactsBucket: 'mezair-sync-production-artifacts',
    databaseName: 'mezair-sync-production-billing',
    databaseId: null,
    deploymentId: 'mezair-backend-production',
    deploymentName: 'Mezair hosted production',
    provisionerName: 'mezair-sync-production-provisioner',
    workos: {
      ...staging.workos,
      desktopClientId: 'client_other_desktop',
      hostedClientId: 'client_other_hosted',
    },
  };
  const configured = {
    ...manifest,
    environments: {
      ...manifest.environments,
      staging: managedProvisionerStaging,
      production,
    },
  };
  assert.equal(validateManifest(configured, 'production').workerName, production.workerName);

  for (const [field, stagingName] of [
    ['workerName', managedProvisionerStaging.provisionerName],
    ['provisionerName', managedProvisionerStaging.workerName],
  ]) {
    assert.throws(
      () =>
        validateManifest(
          {
            ...configured,
            environments: {
              ...configured.environments,
              production: { ...production, [field]: stagingName },
            },
          },
          'production',
        ),
      /must not reuse either staging Worker/,
    );
  }

  configured.environments.production.workos.desktopClientId =
    managedProvisionerStaging.workos.hostedClientId;
  assert.throws(
    () => validateManifest(configured, 'production'),
    /desktopClientId must use the production WorkOS application/,
  );

  configured.environments.production.workos.desktopClientId = 'client_other_desktop';
  configured.environments.production.artifactsBucket =
    managedProvisionerStaging.artifactsBucket;
  assert.throws(
    () => validateManifest(configured, 'production'),
    /artifactsBucket must be separate/,
  );
});

test('target vars retain optional settings but lock deployment and WorkOS identity', () => {
  const vars = mergeTargetVars(
    {
      HOSTED_CHECKOUT_ENABLED: 'true',
      MEZAIR_CLOUD_AGENTS_ENABLED: 'true',
      HOSTED_SYNC_LIMITS: '{"jobs":10}',
      OIDC_CLIENT_ID: 'client_stale',
    },
    staging,
  );
  assert.equal(vars.HOSTED_CHECKOUT_ENABLED, 'true');
  assert.equal(vars.MEZAIR_CLOUD_AGENTS_ENABLED, 'true');
  assert.equal(vars.HOSTED_SYNC_LIMITS, '{"jobs":10}');
  assert.equal(vars.OIDC_CLIENT_ID, staging.workos.desktopClientId);
  assert.equal(vars.MEZAIR_DEPLOYMENT_ID, staging.deploymentId);
  assert.equal(vars.HOSTED_BILLING_ENVIRONMENT, 'staging');
  assert.equal(vars.MEZAIR_MESH_MANAGED_ENDPOINTS, 'false');
  assert.equal(mergeTargetVars({}, staging).MEZAIR_CLOUD_AGENTS_ENABLED, 'false');
  assert.equal(
    mergeTargetVars({ MEZAIR_MESH_MANAGED_ENDPOINTS: 'true' }, staging)
      .MEZAIR_MESH_MANAGED_ENDPOINTS,
    'true',
  );
  assert.throws(
    () => mergeTargetVars({ MEZAIR_DEV_SPIKE: 'true' }, staging),
    /invalid or secret Worker var/,
  );
  for (const name of [
    'CLOUDFLARE_TUNNEL_ACCOUNT_ID',
    'CLOUDFLARE_TUNNEL_ZONE_ID',
    'CLOUDFLARE_TUNNEL_API_TOKEN',
  ]) {
    assert.throws(
      () => mergeTargetVars({ [name]: 'must-remain-protected' }, staging),
      /invalid or secret Worker var/,
    );
  }
});

function hostedConfig(target, environment, extraVars = {}) {
  return {
    name: target.workerName,
    account_id: target.accountId,
    vars: {
      HOSTED_BILLING_ENFORCEMENT: 'true',
      HOSTED_BILLING_ENVIRONMENT: environment,
      HOSTED_CHECKOUT_ENABLED: 'false',
      MEZAIR_CLOUD_AGENTS_ENABLED: 'false',
      MEZAIR_MESH_MANAGED_ENDPOINTS: 'false',
      MEZAIR_DEPLOYMENT_ID: target.deploymentId,
      MEZAIR_DEPLOYMENT_NAME: target.deploymentName,
      HOSTED_WORKOS_CLIENT_ID: target.workos.hostedClientId,
      OIDC_ISSUER: target.workos.issuer,
      OIDC_CLIENT_ID: target.workos.desktopClientId,
      ...extraVars,
    },
    r2_buckets: [{ binding: 'ARTIFACTS', bucket_name: target.artifactsBucket }],
    d1_databases: [
      {
        binding: 'HOSTED_DB',
        database_name: target.databaseName,
        database_id: target.databaseId ?? 'unprovisioned',
      },
    ],
    services: target.managedProvisioner
      ? [{ binding: 'MANAGED_PROVISIONER', service: target.provisionerName }]
      : [],
  };
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}

test('generated config pins its WorkOS clients and billing environment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-config-test-'));
  const configPath = join(directory, 'staging.json');
  const valid = hostedConfig(staging, 'staging');
  try {
    writeJson(configPath, valid);
    assert.equal(validateGeneratedConfig(configPath, staging, 'staging').name, staging.workerName);

    writeJson(configPath, hostedConfig(staging, 'production'));
    assert.throws(
      () => validateGeneratedConfig(configPath, staging, 'staging'),
      /wrong HOSTED_BILLING_ENVIRONMENT/,
    );

    writeJson(configPath, {
      ...valid,
      vars: { ...valid.vars, OIDC_CLIENT_ID: 'client_wrong_environment' },
    });
    assert.throws(
      () => validateGeneratedConfig(configPath, staging, 'staging'),
      /OIDC_CLIENT_ID does not match the selected target/,
    );

    writeJson(configPath, {
      ...valid,
      vars: { ...valid.vars, MEZAIR_MESH_MANAGED_ENDPOINTS: 'yes' },
    });
    assert.throws(
      () => validateGeneratedConfig(configPath, staging, 'staging'),
      /MEZAIR_MESH_MANAGED_ENDPOINTS must be the literal string/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('migration admission IDs are strict, bounded, and unique per environment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-config-test-'));
  const configPath = join(directory, 'staging.json');
  try {
    writeJson(
      configPath,
      hostedConfig(staging, 'staging', {
        HOSTED_ADMITTED_WORKOS_USER_IDS: '["user_existingA","user_existingB"]',
      }),
    );
    assert.equal(validateGeneratedConfig(configPath, staging, 'staging').name, staging.workerName);

    for (const value of ['not-json', '["alice@example.com"]', '["user_same","user_same"]']) {
      writeJson(
        configPath,
        hostedConfig(staging, 'staging', { HOSTED_ADMITTED_WORKOS_USER_IDS: value }),
      );
      assert.throws(
        () => validateGeneratedConfig(configPath, staging, 'staging'),
        /HOSTED_ADMITTED_WORKOS_USER_IDS/,
      );
    }

    writeJson(
      configPath,
      hostedConfig(staging, 'staging', {
        HOSTED_ADMITTED_WORKOS_USER_IDS: JSON.stringify(
          Array.from({ length: 1001 }, (_, index) => `user_migration${index}`),
        ),
      }),
    );
    assert.throws(
      () => validateGeneratedConfig(configPath, staging, 'staging'),
      /at most 1,000 unique WorkOS user IDs/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generated production config rejects the staging-only early checkout flag', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-config-test-'));
  const production = {
    ...staging,
    stage: 'production',
    workerName: 'mezair-sync-hosted-production',
    baseUrl: 'https://mezair-sync-hosted-production.example.workers.dev',
    artifactsBucket: 'mezair-sync-hosted-production-artifacts',
    databaseName: 'mezair-sync-hosted-production-billing',
    databaseId: '7b42c49a-c234-496f-9241-5f3912d80037',
    deploymentId: 'mezair-backend-production',
    deploymentName: 'Mezair hosted production',
    provisionerName: 'mezair-sync-hosted-production-provisioner',
    workos: {
      ...staging.workos,
      desktopClientId: 'client_prod_desktop',
      hostedClientId: 'client_prod_site',
    },
  };
  const configPath = join(directory, 'production.json');
  try {
    writeJson(
      configPath,
      hostedConfig(production, 'production', { HOSTED_ALLOW_EARLY_CHECKOUT: 'true' }),
    );
    assert.throws(
      () => validateGeneratedConfig(configPath, production, 'production'),
      /must not set HOSTED_ALLOW_EARLY_CHECKOUT/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('beta deploys without Stripe prices and paid signup requires explicit checkout configuration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-config-test-'));
  const production = {
    ...staging,
    stage: 'production',
    workerName: 'mezair-sync-hosted-production',
    baseUrl: 'https://mezair-sync-hosted-production.example.workers.dev',
    artifactsBucket: 'mezair-sync-hosted-production-artifacts',
    databaseName: 'mezair-sync-hosted-production-billing',
    databaseId: '7b42c49a-c234-496f-9241-5f3912d80037',
    deploymentId: 'mezair-backend-production',
    deploymentName: 'Mezair hosted production',
    provisionerName: 'mezair-sync-hosted-production-provisioner',
    workos: {
      ...staging.workos,
      desktopClientId: 'client_prod_desktop',
      hostedClientId: 'client_prod_site',
    },
  };
  const productionPath = join(directory, 'production.json');
  try {
    writeJson(productionPath, hostedConfig(production, 'production'));
    assert.equal(
      validateGeneratedConfig(productionPath, production, 'production').name,
      production.workerName,
    );

    writeJson(
      productionPath,
      hostedConfig(production, 'production', { HOSTED_CHECKOUT_ENABLED: 'true' }),
    );
    assert.throws(
      () => validateGeneratedConfig(productionPath, production, 'production'),
      /checkout requires STRIPE_PRICE_SYNC_MONTHLY/,
    );

    writeJson(
      productionPath,
      hostedConfig(production, 'production', { MEZAIR_CLOUD_AGENTS_ENABLED: 'true' }),
    );
    assert.equal(
      validateGeneratedConfig(productionPath, production, 'production').name,
      production.workerName,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('optional Compliance prices are distinct even when checkout is closed', () => {
  const check = (overrides) =>
    validateCheckoutSecrets(
      {
        vars: {
          HOSTED_CHECKOUT_ENABLED: 'false',
          STRIPE_PRICE_SYNC_MONTHLY: 'price_personal',
          STRIPE_PRICE_TEAM_ANNUAL: 'price_team',
          STRIPE_PRICE_COMPLIANCE_MONTHLY: 'price_compliance',
          ...overrides,
        },
      },
      {},
      'staging',
    );
  assert.doesNotThrow(() => check({}));
  assert.doesNotThrow(() => check({ STRIPE_PRICE_COMPLIANCE_ANNUAL: 'price_compliance_year' }));
  for (const other of ['price_personal', 'price_team', 'price_compliance']) {
    assert.throws(() => check({ STRIPE_PRICE_COMPLIANCE_ANNUAL: other }), /must be unique/);
  }
  assert.throws(() => check({ STRIPE_PRICE_COMPLIANCE_MONTHLY: 'prod_x' }), /Stripe price ID/);
});

test('paid signup can be explicitly enabled only with prices, HTTPS return URLs and Stripe secrets', () => {
  const config = {
    vars: {
      HOSTED_CHECKOUT_ENABLED: 'true',
      STRIPE_PRICE_SYNC_MONTHLY: 'price_personal_month',
      STRIPE_PRICE_SYNC_ANNUAL: 'price_personal_year',
      STRIPE_PRICE_TEAM_MONTHLY: 'price_team_month',
      STRIPE_PRICE_TEAM_ANNUAL: 'price_team_year',
      HOSTED_CHECKOUT_SUCCESS_URL: 'https://example.test/account/billing',
      HOSTED_CHECKOUT_CANCEL_URL: 'https://example.test/account/billing',
      HOSTED_PORTAL_RETURN_URL: 'https://example.test/account/billing',
    },
  };
  assert.throws(
    () => validateCheckoutSecrets(config, {}, 'staging'),
    /requires both Stripe secrets/,
  );
  assert.doesNotThrow(() =>
    validateCheckoutSecrets(
      config,
      {
        STRIPE_SECRET_KEY: 'sk_test_fake',
        STRIPE_WEBHOOK_SECRET: 'whsec_fake',
      },
      'staging',
    ),
  );
});

test('production migration list cannot reuse staging WorkOS user IDs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-config-test-'));
  const production = {
    ...staging,
    stage: 'production',
    workerName: 'mezair-sync-hosted-production',
    baseUrl: 'https://mezair-sync-hosted-production.example.workers.dev',
    artifactsBucket: 'mezair-sync-hosted-production-artifacts',
    databaseName: 'mezair-sync-hosted-production-billing',
    databaseId: '7b42c49a-c234-496f-9241-5f3912d80037',
    deploymentId: 'mezair-backend-production',
    deploymentName: 'Mezair hosted production',
    provisionerName: 'mezair-sync-hosted-production-provisioner',
    workos: {
      ...staging.workos,
      desktopClientId: 'client_prod_desktop',
      hostedClientId: 'client_prod_site',
    },
  };
  const stagePath = join(directory, 'staging.json');
  const productionPath = join(directory, 'production.json');
  try {
    writeJson(
      stagePath,
      hostedConfig(staging, 'staging', {
        HOSTED_ADMITTED_WORKOS_USER_IDS: '["user_stage_only"]',
      }),
    );
    writeJson(
      productionPath,
      hostedConfig(production, 'production', {
        HOSTED_ADMITTED_WORKOS_USER_IDS: '["user_prod_only"]',
      }),
    );
    assert.equal(
      validateGeneratedConfig(productionPath, production, 'production', false, stagePath).name,
      production.workerName,
    );

    writeJson(
      productionPath,
      hostedConfig(production, 'production', {
        HOSTED_ADMITTED_WORKOS_USER_IDS: '["user_stage_only"]',
      }),
    );
    assert.throws(
      () => validateGeneratedConfig(productionPath, production, 'production', false, stagePath),
      /must not reuse Staging WorkOS user IDs/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('backend secrets keep WorkOS and Stripe environment credentials correctly scoped', () => {
  const shared = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'w'.repeat(40) }),
    WORKOS_API_KEY: 'sk_test_workos_staging',
    WORKOS_WEBHOOK_SECRET: 'WorkOSDashboardSecret12345',
    MANAGED_PROVISIONER_TOKEN: 'p'.repeat(40),
  };
  validateBackendSecrets(shared, staging, 'staging');
  validateBackendSecrets(
    {
      ...shared,
      HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: 'o'.repeat(40) }),
    },
    staging,
    'staging',
  );
  assert.throws(
    () =>
      validateBackendSecrets(
        {
          ...shared,
          HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: 'w'.repeat(40) }),
        },
        staging,
        'staging',
      ),
    /must not reuse a HOSTED_SERVICE_KEYS secret/,
  );
  assert.throws(
    () => validateCheckoutSecrets({ vars: { HOSTED_CHECKOUT_ENABLED: 'true' } }, shared, 'staging'),
    /checkout requires STRIPE_PRICE_SYNC_MONTHLY/,
  );
  validateCheckoutSecrets({ vars: { HOSTED_CHECKOUT_ENABLED: 'false' } }, shared, 'staging');
  validateCheckoutSecrets({ vars: { HOSTED_CHECKOUT_ENABLED: 'false' } }, {}, 'production');
  validateStripeSecretMode('sk_test_staging', 'staging');
  validateStripeSecretMode('sk_live_production', 'production');
  validateStripeSecretMode('rk_test_staging', 'staging');
  validateStripeSecretMode('rk_live_production', 'production');
  for (const prefix of ['sk', 'rk']) {
    assert.throws(
      () => validateStripeSecretMode(`${prefix}_live_wrong`, 'staging'),
      /test Stripe mode/,
    );
    assert.throws(
      () => validateStripeSecretMode(`${prefix}_test_wrong`, 'production'),
      /live Stripe mode/,
    );
  }
  assert.throws(() => validateStripeSecretMode('pk_test_wrong', 'staging'), /test Stripe mode/);
  assert.throws(() => validateStripeSecretMode('pk_live_wrong', 'production'), /live Stripe mode/);
  assert.throws(
    () =>
      validateBackendSecrets(
        { ...shared, STRIPE_SECRET_KEY: 'sk_live_wrong', STRIPE_WEBHOOK_SECRET: 'whsec_test' },
        staging,
        'staging',
      ),
    /test Stripe mode/,
  );
  assert.throws(
    () => validateBackendSecrets({ ...shared, WORKOS_API_KEY: '' }, staging, 'staging'),
    /WORKOS_API_KEY/,
  );
  assert.throws(
    () =>
      validateBackendSecrets({ ...shared, WORKOS_WEBHOOK_SECRET: 'invalid' }, staging, 'staging'),
    /WORKOS_WEBHOOK_SECRET/,
  );
});

test('managed tunnel credentials are protected and required only when the generated flag is on', () => {
  const managed = {
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-cloudflare-token',
  };
  const base = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'w'.repeat(40) }),
    WORKOS_API_KEY: 'sk_test_workos_staging',
    WORKOS_WEBHOOK_SECRET: 'WorkOSDashboardSecret12345',
    MANAGED_PROVISIONER_TOKEN: 'p'.repeat(40),
  };

  assert.doesNotThrow(() => validateBackendSecrets(base, staging, 'staging'));
  assert.throws(
    () =>
      validateBackendSecrets(base, staging, 'staging', {
        managedEndpointsEnabled: true,
      }),
    /requires CLOUDFLARE_TUNNEL_ACCOUNT_ID/,
  );
  assert.doesNotThrow(() =>
    validateBackendSecrets({ ...base, ...managed }, staging, 'staging', {
      managedEndpointsEnabled: true,
    }),
  );
  assert.throws(
    () =>
      validateBackendSecrets(
        { ...base, ...managed, CLOUDFLARE_TUNNEL_ZONE_ID: ' ' },
        staging,
        'staging',
        { managedEndpointsEnabled: true },
      ),
    /requires CLOUDFLARE_TUNNEL_ZONE_ID/,
  );
});

test('production requires staging secrets and rejects keys shared across HMAC audiences', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-secrets-test-'));
  const stagingSecretPath = join(directory, 'staging-secrets.json');
  const stageSiteKey = 's'.repeat(48);
  const stageOperatorKey = 'o'.repeat(48);
  const stageSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: stageSiteKey }),
    HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: stageOperatorKey }),
    WORKOS_API_KEY: 'sk_workos_staging_unique',
    WORKOS_WEBHOOK_SECRET: 'whsec_staging_unique',
    MANAGED_PROVISIONER_TOKEN: 'p'.repeat(48),
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-cloudflare-token',
  };
  const productionSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'x'.repeat(48) }),
    HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: 'y'.repeat(48) }),
    WORKOS_API_KEY: 'sk_workos_production_unique',
    WORKOS_WEBHOOK_SECRET: 'whsec_production_unique',
    MANAGED_PROVISIONER_TOKEN: 'q'.repeat(48),
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'production-cloudflare-token',
  };
  const targetManifest = {
    ...manifest,
    environments: {
      ...manifest.environments,
      staging: {
        ...staging,
        secrets: { ...staging.secrets, backendFile: stagingSecretPath },
      },
    },
  };
  try {
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, productionSecrets),
      /requires the Staging backend secret file/,
    );
    writeJson(stagingSecretPath, stageSecrets);
    assert.doesNotThrow(() => assertProductionSecretsAreFresh(targetManifest, productionSecrets));

    assert.throws(
      () =>
        assertProductionSecretsAreFresh(targetManifest, {
          ...productionSecrets,
          CLOUDFLARE_TUNNEL_API_TOKEN: stageSecrets.CLOUDFLARE_TUNNEL_API_TOKEN,
        }),
      /Production secret CLOUDFLARE_TUNNEL_API_TOKEN reuses staging/,
    );

    assert.throws(
      () =>
        assertProductionSecretsAreFresh(targetManifest, {
          ...productionSecrets,
          HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: stageSiteKey }),
        }),
      /must not reuse keys from either staging audience/,
    );
    assert.throws(
      () =>
        assertProductionSecretsAreFresh(targetManifest, {
          ...productionSecrets,
          WORKOS_API_KEY: stageSecrets.WORKOS_API_KEY,
        }),
      /Production secret WORKOS_API_KEY reuses staging/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production isolation compares dotenv staging secrets and rejects an ambient staging source', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-env-isolation-test-'));
  const envPath = join(directory, 'staging.env');
  const stageToken = 'p'.repeat(48);
  const stageSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 's'.repeat(48) }),
    WORKOS_API_KEY: 'sk_workos_staging_unique',
    WORKOS_WEBHOOK_SECRET: 'whsec_staging_unique',
    MANAGED_PROVISIONER_TOKEN: stageToken,
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-cloudflare-token',
  };
  const productionSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'x'.repeat(48) }),
    WORKOS_API_KEY: 'sk_workos_production_unique',
    WORKOS_WEBHOOK_SECRET: 'whsec_production_unique',
    MANAGED_PROVISIONER_TOKEN: 'q'.repeat(48),
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'production-cloudflare-token',
  };
  const targetManifest = {
    ...manifest,
    environments: {
      ...manifest.environments,
      staging: { ...staging, secrets: { backendEnvFile: envPath } },
    },
  };
  try {
    writeFileSync(
      envPath,
      `MEZAIR_DEPLOYMENT_ENV=staging\n${Object.entries(stageSecrets)
        .map(([key, value]) => `${key}='${value}'`)
        .join('\n')}\n`,
    );
    assert.doesNotThrow(() => assertProductionSecretsAreFresh(targetManifest, productionSecrets));
    assert.throws(
      () =>
        assertProductionSecretsAreFresh(targetManifest, {
          ...productionSecrets,
          WORKOS_API_KEY: stageSecrets.WORKOS_API_KEY,
        }),
      /Production secret WORKOS_API_KEY reuses staging/,
    );

    targetManifest.environments.staging.secrets = { backendEnv: 'process' };
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, productionSecrets),
      /process environment secrets cannot supply both environments/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('fingerprint isolation rejects reused scalar and renamed HMAC credentials without staging secrets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-fingerprints-test-'));
  const referencePath = join(directory, 'staging-fingerprints.json');
  const stageSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ oldWebsite: 's'.repeat(48) }),
    HOSTED_OPERATOR_KEYS: JSON.stringify({ oldOperator: 'o'.repeat(48) }),
    WORKOS_API_KEY: 'sk_test_staging_unique',
    WORKOS_WEBHOOK_SECRET: 'staging_webhook_unique',
    MANAGED_PROVISIONER_TOKEN: 'p'.repeat(48),
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-tunnel-token',
  };
  const productionSecrets = {
    ...stageSecrets,
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'x'.repeat(48) }),
    HOSTED_OPERATOR_KEYS: JSON.stringify({ operator: 'y'.repeat(48) }),
    WORKOS_API_KEY: 'sk_production_unique',
    WORKOS_WEBHOOK_SECRET: 'production_webhook_unique',
    MANAGED_PROVISIONER_TOKEN: 'q'.repeat(48),
    CLOUDFLARE_TUNNEL_API_TOKEN: 'production-tunnel-token',
  };
  const targetManifest = {
    ...manifest,
    stagingSecretFingerprintsFile: referencePath,
    environments: {
      ...manifest.environments,
      staging: { ...staging, secrets: { backendEnv: 'process' } },
    },
  };
  try {
    const reference = createBackendSecretFingerprints(stageSecrets);
    const serialized = JSON.stringify(reference);
    for (const value of Object.values(stageSecrets))
      assert.equal(serialized.includes(value), false);
    writeJson(referencePath, reference);
    assert.doesNotThrow(() => assertProductionSecretsAreFresh(targetManifest, productionSecrets));
    for (const name of [
      'WORKOS_API_KEY',
      'WORKOS_WEBHOOK_SECRET',
      'MANAGED_PROVISIONER_TOKEN',
      'CLOUDFLARE_TUNNEL_API_TOKEN',
    ]) {
      assert.throws(
        () =>
          assertProductionSecretsAreFresh(targetManifest, {
            ...productionSecrets,
            [name]: stageSecrets[name],
          }),
        new RegExp(`Production secret ${name} reuses staging`),
      );
    }
    for (const name of ['HOSTED_SERVICE_KEYS', 'HOSTED_OPERATOR_KEYS']) {
      const reused = Object.values(JSON.parse(stageSecrets[name]))[0];
      assert.throws(
        () =>
          assertProductionSecretsAreFresh(targetManifest, {
            ...productionSecrets,
            [name]: JSON.stringify({ renamed: reused }, null, 2),
          }),
        /reuses a staging key/,
      );
      const other = name === 'HOSTED_SERVICE_KEYS' ? 'HOSTED_OPERATOR_KEYS' : 'HOSTED_SERVICE_KEYS';
      assert.throws(
        () =>
          assertProductionSecretsAreFresh(targetManifest, {
            ...productionSecrets,
            [other]: JSON.stringify({ crossed: reused }),
          }),
        /must not reuse keys from either staging audience/,
      );
    }
    rmSync(referencePath);
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, productionSecrets),
      /missing or invalid JSON/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production tunnel secrets require a complete staging tunnel fingerprint reference', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-tunnel-fingerprints-test-'));
  const referencePath = join(directory, 'fingerprints.json');
  const stageSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 's'.repeat(48) }),
    WORKOS_API_KEY: 'sk_staging_unique',
    WORKOS_WEBHOOK_SECRET: 'staging_webhook_unique',
  };
  const productionSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 'x'.repeat(48) }),
    WORKOS_API_KEY: 'sk_production_unique',
    WORKOS_WEBHOOK_SECRET: 'production_webhook_unique',
  };
  const targetManifest = { ...manifest, stagingSecretFingerprintsFile: referencePath };
  try {
    const coreReference = createBackendSecretFingerprints(stageSecrets);
    writeJson(referencePath, coreReference);
    assert.doesNotThrow(() => assertProductionSecretsAreFresh(targetManifest, productionSecrets));
    const withTunnel = {
      ...productionSecrets,
      CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-tunnel-token',
    };
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, withTunnel),
      /require a staging CLOUDFLARE_TUNNEL_API_TOKEN fingerprint/,
    );
    for (const invalid of [[], ['not-a-hash']]) {
      writeJson(referencePath, {
        ...coreReference,
        fingerprints: { ...coreReference.fingerprints, CLOUDFLARE_TUNNEL_API_TOKEN: invalid },
      });
      assert.throws(
        () => assertProductionSecretsAreFresh(targetManifest, withTunnel),
        /incomplete or malformed/,
      );
    }
    writeJson(
      referencePath,
      createBackendSecretFingerprints({
        ...stageSecrets,
        CLOUDFLARE_TUNNEL_API_TOKEN: 'staging-tunnel-token',
      }),
    );
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, withTunnel),
      /Production secret CLOUDFLARE_TUNNEL_API_TOKEN reuses staging/,
    );
    assert.doesNotThrow(() =>
      assertProductionSecretsAreFresh(targetManifest, {
        ...withTunnel,
        CLOUDFLARE_TUNNEL_API_TOKEN: 'independent-production-tunnel-token',
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('fingerprint isolation fails closed on incomplete or malformed references', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-fingerprints-test-'));
  const referencePath = join(directory, 'fingerprints.json');
  const secrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 's'.repeat(48) }),
    WORKOS_API_KEY: 'sk_test_staging_unique',
    WORKOS_WEBHOOK_SECRET: 'staging_webhook_unique',
  };
  const reference = createBackendSecretFingerprints(secrets);
  const targetManifest = { ...manifest, stagingSecretFingerprintsFile: referencePath };
  const altered = (change) => {
    const copy = structuredClone(reference);
    change(copy);
    return copy;
  };
  try {
    for (const invalid of [
      {},
      null,
      [],
      { ...reference, algorithm: 'md5' },
      altered((x) => {
        delete x.fingerprints.HOSTED_SERVICE_KEYS;
      }),
      altered((x) => {
        x.fingerprints.WORKOS_API_KEY = [];
      }),
      altered((x) => {
        x.fingerprints.HOSTED_SERVICE_KEYS = ['not-a-hash'];
      }),
      altered((x) => {
        x.fingerprints.unknown = ['a'.repeat(64)];
      }),
      altered((x) => {
        x.fingerprints.WORKOS_API_KEY = ['a'.repeat(64), 'b'.repeat(64)];
      }),
    ]) {
      writeJson(referencePath, invalid);
      assert.throws(
        () => assertProductionSecretsAreFresh(targetManifest, secrets),
        /incomplete or malformed/,
      );
    }
    writeJson(referencePath, reference);
    assert.throws(
      () => assertProductionSecretsAreFresh(targetManifest, {}),
      /complete core backend secret set/,
    );
    const managed = {
      ...targetManifest,
      environments: {
        ...manifest.environments,
        staging: managedProvisionerStaging,
      },
    };
    assert.throws(
      () => assertProductionSecretsAreFresh(managed, secrets),
      /incomplete or malformed/,
    );
    assert.throws(
      () => validateManifest({ ...manifest, stagingSecretFingerprintsFile: '' }, 'production'),
      /non-empty path/,
    );
    const target = { ...staging, secrets: { backendFile: referencePath } };
    assert.throws(() => readBackendSecrets(target, 'staging'), /invalid shape/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('secret forwarding files contain only selected values, use mode 0600, and always clean up', () => {
  let successfulFiles;
  const status = withSecretFiles(
    {
      backendSecrets: {
        WORKOS_API_KEY: 'sk_test_selected',
        WEBSITE_SENTRY_AUTH_TOKEN: 'must-not-be-forwarded',
      },
      provisionerToken: 'p'.repeat(48),
    },
    (files) => {
      successfulFiles = files;
      const backendStat = statSync(files.backendSecretFile);
      const tokenStat = statSync(files.provisionerTokenFile);
      assert.equal(backendStat.mode & 0o777, 0o600);
      assert.equal(tokenStat.mode & 0o777, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(files.backendSecretFile, 'utf8')), {
        WORKOS_API_KEY: 'sk_test_selected',
      });
      assert.equal(readFileSync(files.provisionerTokenFile, 'utf8'), 'p'.repeat(48));
      return 17;
    },
  );
  assert.equal(status, 17);
  assert.equal(existsSync(successfulFiles.backendSecretFile), false);
  assert.equal(existsSync(successfulFiles.provisionerTokenFile), false);

  let failedFiles;
  assert.throws(
    () =>
      withSecretFiles({ backendSecrets: { WORKOS_API_KEY: 'sk_test_selected' } }, (files) => {
        failedFiles = files;
        throw new Error('simulated CLI failure');
      }),
    /simulated CLI failure/,
  );
  assert.equal(existsSync(failedFiles.backendSecretFile), false);
});

test('run forwards dotenv secrets through temporary files and cleans them up on CLI outcomes', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  const workerName = `mezair-sync-hosted-env-test-${suffix}`;
  const target = {
    ...managedProvisionerStaging,
    workerName,
    provisionerName: `${workerName}-provisioner`,
  };
  const directory = mkdtempSync(join(tmpdir(), 'hosted-env-run-test-'));
  const manifestPath = join(directory, 'targets.json');
  const envPath = join(directory, 'staging.env');
  const outputDir = join(BACKEND_DIR, '.wrangler', 'mesh', target.workerName);
  const configPath = join(outputDir, 'wrangler.jsonc');
  const managedToken = 'p'.repeat(48);
  const backendSecrets = {
    HOSTED_SERVICE_KEYS: JSON.stringify({ website: 's'.repeat(48) }),
    WORKOS_API_KEY: 'sk_test_workos_run_staging',
    WORKOS_WEBHOOK_SECRET: 'whsec_run_staging_unique_value',
    MANAGED_PROVISIONER_TOKEN: managedToken,
    CLOUDFLARE_TUNNEL_ACCOUNT_ID: 'shared-cloudflare-account',
    CLOUDFLARE_TUNNEL_ZONE_ID: 'shared-cloudflare-zone',
    CLOUDFLARE_TUNNEL_API_TOKEN: 'optional-cloudflare-token',
  };
  const envContents = `MEZAIR_DEPLOYMENT_ENV=staging\n${Object.entries(backendSecrets)
    .map(([key, value]) => `${key}='${value}'`)
    .join('\n')}\nWEBSITE_SENTRY_AUTH_TOKEN=website-only-secret\n`;
  const targetManifest = {
    ...manifest,
    environments: {
      ...manifest.environments,
      staging: { ...target, secrets: { backendEnvFile: envPath } },
    },
  };
  const previousDeploymentEnv = process.env.MEZAIR_DEPLOYMENT_ENV;
  delete process.env.MEZAIR_DEPLOYMENT_ENV;
  try {
    writeFileSync(manifestPath, JSON.stringify(targetManifest));
    writeFileSync(envPath, envContents);
    mkdirSync(outputDir, { recursive: true });
    writeJson(configPath, hostedConfig(target, 'staging'));
    writeJson(join(outputDir, 'provisioner.jsonc'), {
      name: target.provisionerName,
      account_id: target.accountId,
      vars: { ALLOW_UNAUTHENTICATED: 'false' },
    });
    const sourceBefore = readFileSync(envPath);
    const args = ['--environment', 'staging', '--manifest', manifestPath, 'secrets'];

    let nonzeroTemporaryPath;
    const status = run(args, (cliArgs, environment) => {
      assert.equal(environment, 'staging');
      const fromFileIndex = cliArgs.indexOf('--from-file');
      assert.notEqual(fromFileIndex, -1);
      const secretPath = cliArgs[fromFileIndex + 1];
      nonzeroTemporaryPath = secretPath;
      assert.notEqual(secretPath, envPath);
      assert.equal(statSync(secretPath).mode & 0o777, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(secretPath, 'utf8')), backendSecrets);
      assert.ok(!cliArgs.includes(managedToken));
      assert.ok(!cliArgs.includes('website-only-secret'));
      return 17;
    });
    assert.equal(status, 17);
    assert.equal(existsSync(nonzeroTemporaryPath), false);
    assert.deepEqual(readFileSync(envPath), sourceBefore);

    writeJson(
      configPath,
      hostedConfig(target, 'staging', { MEZAIR_MESH_MANAGED_ENDPOINTS: 'true' }),
    );
    writeFileSync(envPath, envContents.replace(/^CLOUDFLARE_TUNNEL_API_TOKEN=.*\n/m, ''));
    assert.throws(
      () => run(args, () => assert.fail('missing tunnel credential reached the CLI')),
      /requires CLOUDFLARE_TUNNEL_API_TOKEN when MEZAIR_MESH_MANAGED_ENDPOINTS is enabled/,
    );
    writeJson(configPath, hostedConfig(target, 'staging'));
    writeFileSync(envPath, envContents);

    let failedTemporaryPath;
    assert.throws(
      () =>
        run(args, (cliArgs) => {
          failedTemporaryPath = cliArgs[cliArgs.indexOf('--from-file') + 1];
          assert.equal(statSync(failedTemporaryPath).mode & 0o777, 0o600);
          throw new Error('simulated CLI invocation failure');
        }),
      /simulated CLI invocation failure/,
    );
    assert.equal(existsSync(failedTemporaryPath), false);
    assert.deepEqual(readFileSync(envPath), sourceBefore);

    let provisionerTemporaryPath;
    const provisionerStatus = run(
      ['--environment', 'staging', '--manifest', manifestPath, 'provisioner', 'secrets'],
      (cliArgs, environment) => {
        assert.equal(environment, 'staging');
        provisionerTemporaryPath = cliArgs[cliArgs.indexOf('--from-file') + 1];
        assert.equal(statSync(provisionerTemporaryPath).mode & 0o777, 0o600);
        assert.equal(readFileSync(provisionerTemporaryPath, 'utf8'), managedToken);
        assert.ok(!cliArgs.includes(managedToken));
        return 0;
      },
    );
    assert.equal(provisionerStatus, 0);
    assert.equal(existsSync(provisionerTemporaryPath), false);
    assert.deepEqual(readFileSync(envPath), sourceBefore);
  } finally {
    if (previousDeploymentEnv === undefined) delete process.env.MEZAIR_DEPLOYMENT_ENV;
    else process.env.MEZAIR_DEPLOYMENT_ENV = previousDeploymentEnv;
    rmSync(outputDir, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
});

test('target command construction pins all resource and generated-config inputs', () => {
  const args = cliArgs('plan', undefined, managedProvisionerStaging, paths, ['--json', '--write']);
  assert.deepEqual(args.slice(0, 4), ['mesh', 'plan', '--backend', BACKEND_DIR]);
  assert.ok(args.includes('--stage') && args.includes('staging'));
  assert.ok(args.includes('--name') && args.includes(staging.workerName));
  assert.ok(args.includes('--bucket') && args.includes(staging.artifactsBucket));
  assert.ok(args.includes('--database') && args.includes(staging.databaseName));
  assert.ok(args.includes('--config-out') && args.includes(paths.config));
  assert.ok(
    args.includes('--managed-provisioner') &&
      args.includes(managedProvisionerStaging.provisionerName),
  );
  assert.ok(!args.includes('--production'));
});

test('staging CI deploys the v2 backend without managed provisioner resources', () => {
  const ciManifest = JSON.parse(
    readFileSync(new URL('../hosted-targets.ci.json', import.meta.url), 'utf8'),
  );
  const target = validateManifest(ciManifest, 'staging');
  assert.equal(target.managedProvisioner, false);
  assert.equal(ciManifest.environments.production.managedProvisioner, false);

  const args = cliArgs('plan', undefined, target, paths, ['--json', '--write']);
  assert.ok(!args.includes('--managed-provisioner'));

  const directory = mkdtempSync(join(tmpdir(), 'hosted-ci-config-'));
  const configPath = join(directory, 'staging.json');
  try {
    writeJson(configPath, hostedConfig(target, 'staging'));
    assert.deepEqual(validateGeneratedConfig(configPath, target, 'staging').services, []);

    writeJson(configPath, {
      ...hostedConfig(target, 'staging'),
      services: [{ binding: 'MANAGED_PROVISIONER', service: 'stale-provisioner' }],
    });
    assert.throws(
      () => validateGeneratedConfig(configPath, target, 'staging'),
      /unexpectedly binds a managed provisioner/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('hosted workflows verify the shared backend protocol and staging uses the saved rollout choice', () => {
  const workflow = readFileSync(
    new URL('../../../../.github/workflows/sync-backend-staging.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /managed_endpoint_pilot:[\s\S]*?type: boolean[\s\S]*?default: false/);
  assert.match(workflow, /import \{ stagingVars \} from '\.\/scripts\/staging-config\.mjs'/);
  assert.match(workflow, /steps\.staging_config\.outputs\.managed_endpoints == 'true'/);
  assert.ok(workflow.includes("import { DESCRIPTOR_VERSION, PROTOCOL } from '../contract/version.ts'"));
  assert.match(workflow, /descriptor\.protocols\.includes\(PROTOCOL\)/);
  const production = readFileSync(
    new URL('../../../../.github/workflows/sync-backend-production.yml', import.meta.url),
    'utf8',
  );
  assert.ok(production.includes("import { DESCRIPTOR_VERSION, PROTOCOL } from '../contract/version.ts'"));
  assert.match(production, /descriptor\.protocols\.includes\(PROTOCOL\)/);
  const descriptor = readFileSync(new URL('../src/descriptor.ts', import.meta.url), 'utf8');
  assert.ok(descriptor.includes('protocols: [PROTOCOL]'));
  assert.doesNotMatch(workflow, /provisioner|mezair-worker|docker info/i);
  assert.match(workflow, /apply --dry-run --json[\s\S]*?migrate --json/);
});

test('arbitrary resource overrides and production test-deployment are rejected', () => {
  assert.throws(
    () => checkedFlags('apply', undefined, ['--bucket', 'wrong'], 'staging'),
    HostedDeployError,
  );
  assert.throws(
    () => checkedFlags('apply', undefined, ['--test-deployment'], 'production'),
    /forbidden for production/,
  );
});

test('a complete production target invokes only the explicitly selected CLI plan', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  const workerName = `mezair-sync-hosted-prod-test-${suffix}`;
  const production = {
    ...staging,
    stage: 'production',
    workerName,
    baseUrl: `https://${workerName}.example.workers.dev`,
    artifactsBucket: `${workerName}-artifacts`,
    databaseName: `${workerName}-billing`,
    databaseId: null,
    deploymentId: 'mezair-backend-production-test',
    deploymentName: 'Mezair hosted production test',
    provisionerName: `${workerName}-provisioner`,
    workos: {
      ...staging.workos,
      desktopClientId: 'client_prod_desktop',
      hostedClientId: 'client_prod_website',
    },
  };
  const fullManifest = { ...manifest, environments: { ...manifest.environments, production } };
  const directory = mkdtempSync(join(tmpdir(), 'hosted-target-test-'));
  const manifestPath = join(directory, 'targets.json');
  const outputDir = join(BACKEND_DIR, '.wrangler', 'mesh', production.workerName);
  const previousDeploymentEnv = process.env.MEZAIR_DEPLOYMENT_ENV;
  delete process.env.MEZAIR_DEPLOYMENT_ENV;
  writeFileSync(manifestPath, JSON.stringify(fullManifest));
  try {
    let invocation;
    const status = run(
      ['--environment', 'production', '--manifest', manifestPath, 'plan', '--json'],
      (args, environment) => {
        invocation = { args, environment };
        return 23;
      },
    );
    assert.equal(status, 23);
    assert.equal(invocation.environment, 'production');
    assert.ok(invocation.args.includes(production.workerName));
    assert.ok(invocation.args.includes(production.artifactsBucket));
    assert.ok(invocation.args.includes(production.databaseName));
    assert.ok(invocation.args.includes('production'));
  } finally {
    if (previousDeploymentEnv === undefined) delete process.env.MEZAIR_DEPLOYMENT_ENV;
    else process.env.MEZAIR_DEPLOYMENT_ENV = previousDeploymentEnv;
    rmSync(outputDir, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
});
