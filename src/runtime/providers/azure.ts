// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Azure OpenAI Provider
// Azure-hosted OpenAI models with enterprise features
// ═══════════════════════════════════════════════════════════════════════════════

import { AzureOpenAI } from 'openai';
import type { GenerationRequest, ProviderCapabilities } from './index';
import { OpenAICompatibleProvider } from './openai-compatible';

// ─────────────────────────────────────────────────────────────────────────────
// Azure OpenAI Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface AzureOpenAIProviderConfig {
  /** Azure OpenAI API key */
  apiKey: string;

  /** Azure resource name (e.g., 'my-resource' from my-resource.openai.azure.com) */
  resourceName: string;

  /**
   * Deployment used when a request names no model. A request's `model` is a
   * deployment name too: on Azure that is what selects the model.
   */
  deployment: string;

  /** API version (defaults to `2024-02-15-preview`) */
  apiVersion?: string;

  /** Model name reported in metadata (for cost tracking) */
  defaultModel?: string;

  /**
   * Ask for token log-probabilities so each answer's confidence is measured
   * (ADR-052). Off by default — see `OpenAICompatibleOptions.logprobs`.
   */
  logprobs?: boolean;
}

/**
 * An Azure resource name becomes the **host** the API key is sent to
 * (`<resource>.openai.azure.com`), so it is checked before any client exists:
 * `evil.example/x?` would otherwise send the key elsewhere. Azure's own rule
 * for a custom subdomain: 2–64 alphanumerics and hyphens, no leading or
 * trailing hyphen.
 */
const RESOURCE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])$/;

/**
 * A deployment name becomes a **path segment** (`/deployments/<name>/…`), so
 * `..` or `/` would reach another endpoint of the resource with the same key.
 * Azure allows letters, digits, `-`, `_` and `.`, up to 64 characters.
 */
const DEPLOYMENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function checkDeployment(name: string): string {
  if (!DEPLOYMENT_NAME.test(name)) {
    throw new Error(
      'Azure OpenAI deployment names are 1-64 letters, digits, "-", "_" or ".", starting with a letter or digit'
    );
  }
  return name;
}

// ─────────────────────────────────────────────────────────────────────────────
// Azure OpenAI Provider
// ─────────────────────────────────────────────────────────────────────────────

export class AzureOpenAIProvider extends OpenAICompatibleProvider {
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: true, // GPT-4V available on Azure
    maxTokens: 16384, // Depends on deployment
    maxContextWindow: 128_000, // GPT-4 Turbo on Azure supports 128K
    models: [
      'gpt-4-turbo',
      'gpt-4',
      'gpt-4-32k',
      'gpt-35-turbo',
      'gpt-35-turbo-16k',
      'gpt-4-vision',
    ],
    // A request names an Azure **deployment**, not a model: the name is chosen
    // by whoever created it in the resource, so nothing here can judge it.
    // Unchecked, and it says so rather than implying a guarantee.
    modelNamespace: {
      kind: 'unconstrained',
      why: 'an Azure request names a deployment chosen by the resource owner, not a vendor model id',
    },
    // Measured from `logprobs` when the host turns it on (ADR-052).
    confidence: this.confidenceCapability(),
  };

  private readonly deployment: string;
  private readonly reportedModel: string;

  constructor(config: AzureOpenAIProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Azure OpenAI API key is required');
    }
    if (!config.resourceName) {
      throw new Error('Azure OpenAI resource name is required');
    }
    if (!config.deployment) {
      throw new Error('Azure OpenAI deployment name is required');
    }
    if (!RESOURCE_NAME.test(config.resourceName)) {
      throw new Error(
        'Azure OpenAI resource names are 2-64 letters, digits or hyphens, not starting or ending with a hyphen'
      );
    }
    checkDeployment(config.deployment);

    super(
      {
        name: 'azure',
        label: 'Azure OpenAI',
        generateError: 'Azure OpenAI generation failed',
        streamError: 'Azure OpenAI streaming failed',
        // `stream_options` is not accepted by every Azure API version; usage
        // is still read from any chunk that carries it.
        streamUsageOption: false,
        defaultTemperature: 0.7,
      },
      // `baseURL` rather than `endpoint`: the SDK would otherwise read
      // OPENAI_BASE_URL / AZURE_OPENAI_ENDPOINT from the environment, and a
      // host's unrelated variable could redirect this key. The SDK inserts
      // `/deployments/<model>` from each request's model.
      new AzureOpenAI({
        apiKey: config.apiKey,
        baseURL: `https://${config.resourceName}.openai.azure.com/openai`,
        apiVersion: config.apiVersion ?? '2024-02-15-preview',
        // Pinned for the same reason as the other vendors' clients: left
        // undefined, the SDK reads OPENAI_ORG_ID / OPENAI_PROJECT_ID.
        organization: null,
        project: null,
      }),
      config.deployment,
      { logprobs: config.logprobs }
    );
    this.deployment = config.deployment;
    this.reportedModel = config.defaultModel ?? 'gpt-4-turbo';
  }

  /** The deployment a request is sent to: its model, or the configured one. */
  protected override resolveModel(request: GenerationRequest): string {
    return checkDeployment(request.model || this.deployment);
  }

  protected override extraMetadata(
    request: GenerationRequest
  ): Record<string, unknown> {
    return {
      deployment: request.model || this.deployment,
      reportedModel: this.reportedModel,
    };
  }
}
