import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MuseCliStatus } from '../../../../shared/muse';
import { MuseConnection } from '../MuseConnection';

const render = (status: MuseCliStatus | null, checking = false) =>
  renderToStaticMarkup(<MuseConnection status={status} checking={checking} refresh={() => {}} />);

describe('Muse Code connection', () => {
  it('distinguishes probing from a missing login, with an explicit retry', () => {
    const checking = render(null, true);
    expect(checking).toContain('Checking your local Muse Code login');
    expect(checking).toContain('disabled');
    expect(checking).not.toContain('Install Muse Code');
    const missing = render({ state: 'api-key', models: [], message: 'An API key is active.' });
    expect(missing).toContain('An API key is active.');
    expect(missing).toContain('muse login');
    expect(missing).toContain('Check again');
    expect(missing).not.toContain('Subscription active');
  });
  it('makes a missing usage observation distinct from a zero balance', () => {
    const ready = render({ state: 'ready', models: [], version: '1.5.5' });
    expect(ready).toContain('CLI 1.5.5');
    expect(ready).toContain('Subscription active');
    expect(ready).toContain('hasn’t reported usage');
    expect(ready).not.toContain('% used');
    expect(ready).toContain('Refresh usage');
  });
  it('shows returned usage and caps the bar without hiding overages', () => {
    const html = render({
      state: 'ready',
      tierName: 'Example',
      models: [],
      allowance: {
        observedAtMs: 10000,
        window: { windowDurationMins: 300, usedPercent: 103, resetsAtMs: 20000 },
        weekly: { usedPercent: 4, resetsAtMs: 30000 },
      },
    });
    expect(html).toContain('5-hour window');
    expect(html).toContain('103% used');
    expect(html).toContain('width:100%');
    expect(html).toContain('4% used');
    expect(html).toContain('Weekly');
  });
});
