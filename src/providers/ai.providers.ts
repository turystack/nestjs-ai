import { AiConfigError } from '@/ai.errors.js'
import {
	AI_PROVIDER_NAMES,
	type AiProvider,
	type AiProviderName,
} from '@/ai.types.js'

import {
	type AnthropicClientLike,
	anthropicProvider,
} from '@/providers/anthropic.provider.js'
import {
	type GeminiClientLike,
	geminiProvider,
} from '@/providers/gemini.provider.js'
import {
	type OpenAiClientLike,
	openAiProvider,
} from '@/providers/openai.provider.js'

/** A client of your own per provider, in place of the SDK's. */
export type AiProviderClients = {
	anthropic?: AnthropicClientLike
	gemini?: GeminiClientLike
	openai?: OpenAiClientLike
}

type Connection = {
	apiKey?: string
	clients: AiProviderClients
	model: string
}

/** Every adapter built by name; only the ones the roles use import their SDK. */
const PROVIDERS: Readonly<
	Record<AiProviderName, (connection: Connection) => AiProvider>
> = {
	anthropic: ({ clients, ...options }) =>
		anthropicProvider({
			...options,
			client: clients.anthropic,
		}),
	gemini: ({ clients, ...options }) =>
		geminiProvider({
			...options,
			client: clients.gemini,
		}),
	openai: ({ clients, ...options }) =>
		openAiProvider({
			...options,
			client: clients.openai,
		}),
}

function isProviderName(value: string): value is AiProviderName {
	return (AI_PROVIDER_NAMES as readonly string[]).includes(value)
}

/**
 * The adapter of one role, checked before anything is served: a known name, a
 * model, and that provider's key unless the project brings its own client.
 */
export function createProvider(input: {
	apiKeys: Partial<Record<AiProviderName, string | undefined>>
	clients: AiProviderClients
	model: string | undefined
	provider: string
	role: string
}): AiProvider {
	const { clients, provider, role } = input

	if (!isProviderName(provider)) {
		throw new AiConfigError(
			`role "${role}": provider "${provider}" is not one of ${[
				...AI_PROVIDER_NAMES,
				'local',
				'none',
			].join(', ')}`,
		)
	}

	const model = input.model?.trim()

	if (!model) {
		throw new AiConfigError(
			`role "${role}": the ${provider} provider needs a model`,
		)
	}

	const apiKey = input.apiKeys[provider]?.trim()

	if (!apiKey && !clients[provider]) {
		throw new AiConfigError(
			`role "${role}": the ${provider} provider needs its API key — set apiKeys.${provider} (${provider.toUpperCase()}_API_KEY), or provider none to turn the role off`,
		)
	}

	return PROVIDERS[provider]({
		apiKey,
		clients,
		model,
	})
}
