import { describe, expect, it } from 'vitest';
import type { ComplianceField } from '../../../../shared/compliance-project';
import { showField } from '../project-model';

const field: ComplianceField = {
  key: 'details',
  label: 'Provider details',
  type: 'text',
  guidance: '',
  required: true,
};
function visible(condition: ComplianceField['condition'], provider?: unknown) {
  return showField({ ...field, condition }, { provider });
}

describe('Compliance field visibility', () => {
  it('matches the shared framework conditions without coercing false or empty input', () => {
    expect(visible(undefined)).toBe(true);
    for (const value of [undefined, null, '']) {
      expect(visible({ field: 'provider', operator: 'exists' }, value)).toBe(false);
    }
    expect(visible({ field: 'provider', operator: 'exists' }, false)).toBe(true);
    expect(visible({ field: 'provider', operator: 'equals', value: false }, false)).toBe(true);
    expect(visible({ field: 'provider', operator: 'not_equals', value: 'false' }, false)).toBe(
      true,
    );
    expect(visible({ field: 'provider', operator: 'includes', value: 'sso' }, ['sso'])).toBe(true);
    expect(visible({ field: 'provider', operator: 'includes', value: 'sso' }, 'sso')).toBe(false);
  });
});
