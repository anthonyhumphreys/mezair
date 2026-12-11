import { useBrand } from '../../contexts/BrandContext';

const sample = `model = "your-deployment"
model_provider = "azure"

[model_providers.azure]
name = "Azure OpenAI"
base_url = "https://your-resource.openai.azure.com/openai/v1"
env_key = "AZURE_OPENAI_API_KEY"
wire_api = "responses"`;

export function AzureCliSetup() {
  const brand = useBrand();
  return (
    <div className="space-y-2 text-xs leading-5 text-text-secondary">
      <p>
        Local Azure chats use your deployment in <code>~/.codex/config.toml</code>. Set{' '}
        <code>AZURE_OPENAI_API_KEY</code> in your environment, then restart {brand.appName}.
      </p>
      <details>
        <summary className="cursor-pointer rounded font-medium text-text-primary focus-visible:ring-2 focus-visible:ring-accent">
          Show Azure configuration example
        </summary>
        <pre className="my-2 overflow-x-auto rounded-md bg-bg-primary p-3 text-text-primary">
          {sample}
        </pre>
        <a
          href="https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/codex?tabs=npm"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline"
        >
          Microsoft setup guide ↗
        </a>
      </details>
    </div>
  );
}
