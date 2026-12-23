import { SETTINGS_CATEGORIES } from './settings-registry';
import type { SettingsCategoryMeta, SettingsPanelMeta } from './settings-registry';

export interface SettingsSearchResult {
  category: SettingsCategoryMeta;
  /** Undefined when the match is the category itself rather than a panel. */
  panel?: SettingsPanelMeta;
  field?: NonNullable<SettingsPanelMeta['fields']>[number];
}

/** Prefer names and aliases over incidental matches in explanatory copy.
 * Keep the registry order for ties, and allow words in any order. */
export function searchSettings(query: string): SettingsSearchResult[] {
  const terms = query.toLowerCase().trim().split(/\s+/);
  const phrase = terms.join(' ');
  if (!phrase) return [];

  const rank = (label: string, aliases: string[] = [], description = '') => {
    const title = label.toLowerCase();
    const keywords = aliases.map((alias) => alias.toLowerCase());
    if (title === phrase) return 6;
    if (keywords.includes(phrase)) return 5;
    if (title.includes(phrase)) return 4;
    if (keywords.some((alias) => alias.includes(phrase))) return 3;
    const names = [title, ...keywords].join(' ');
    if (terms.every((term) => names.includes(term))) return 2;
    const text = names + ' ' + description.toLowerCase();
    return terms.every((term) => text.includes(term)) ? 1 : 0;
  };

  const matches: { result: SettingsSearchResult; score: number }[] = [];
  for (const category of SETTINGS_CATEGORIES) {
    const categoryStart = matches.length;
    for (const panel of category.panels) {
      const panelStart = matches.length;
      for (const field of panel.fields ?? []) {
        const score = rank(field.label, field.aliases);
        if (score) matches.push({ result: { category, panel, field }, score });
      }
      if (matches.length > panelStart) continue;
      const score = rank(panel.title, panel.keywords, panel.description);
      if (score) matches.push({ result: { category, panel }, score });
    }
    if (matches.length === categoryStart) {
      const score = rank(category.label, category.keywords, category.description);
      if (score) matches.push({ result: { category }, score });
    }
  }
  return matches.sort((a, b) => b.score - a.score).map(({ result }) => result);
}
