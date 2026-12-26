import { createRequire } from 'node:module';

const SENTRY_DSN =
  'https://78b747e5e476aa804c1cf6160ba2dc5b@o4506611249643520.ingest.us.sentry.io/4511982729363456';

export interface TelemetryStartupOptions {
  enabled: boolean;
  release: string;
  environment: 'development' | 'production';
}

export function initializeTelemetry(options: TelemetryStartupOptions): boolean {
  if (!options.enabled) {
    console.log('[Telemetry] Crash reporting is disabled');
    return false;
  }

  try {
    // Opted-in launches need synchronous registration before Electron is ready.
    const Sentry: typeof import('@sentry/electron/main') = createRequire(import.meta.url)(
      '@sentry/electron/main',
    );
    Sentry.init({
      dsn: SENTRY_DSN,
      release: options.release,
      environment: options.environment,
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      tracesSampleRate: 0,
      integrations: (integrations) =>
        integrations.filter(
          (integration) =>
            !['MainProcessSession', 'BrowserWindowSession', 'Screenshots'].includes(
              integration.name,
            ),
        ),
    });
    console.log('[Telemetry] Crash reporting is enabled');
    return true;
  } catch (error) {
    console.warn('[Telemetry] Failed to initialize crash reporting:', error);
    return false;
  }
}
