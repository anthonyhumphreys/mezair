import type { MermaidConfig } from 'mermaid';

// Mermaid configuration is global. Serialize initialization and rendering so ADR and
// canvas previews keep their own theme and security settings when rendered together.
let pending: Promise<unknown> = Promise.resolve();

export function renderMermaid(id: string, source: string, config: MermaidConfig) {
  const result = pending.then(async () => {
    const { default: mermaid } = await import('mermaid');
    // The SVG sanitiser removes HTML label contents inside foreignObject.
    // Keep labels as SVG text even when a diagram supplies its own config.
    mermaid.initialize({
      ...config,
      htmlLabels: false,
      secure: [...(config.secure ?? []), 'htmlLabels'],
    });
    return mermaid.render(id, source);
  });
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
