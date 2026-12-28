import type { AiProvider } from '@/ai.types.js'

import {
	lazyClient,
	type ProviderOptions,
	providerFailure,
	sdkMissing,
} from '@/providers/provider-support.js'

/** Lets a request a safety classifier declined be answered by a fallback model, in the same call. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

type AnthropicUsage = {
	input_tokens: number
	output_tokens: number
}

/** The Messages API answer, as far as this adapter reads it. */
type AnthropicMessage = {
	content: {
		text?: string
		type: string
	}[]
	model?: string
	stop_details?: {
		category?: string | null
	} | null
	stop_reason: string | null
	usage: AnthropicUsage & {
		/** Every model that ran. The counts above are of the last one alone. */
		iterations?: AnthropicUsage[] | null
	}
}

type CreateMessage = (
	body: Record<string, unknown>,
	options?: {
		signal?: AbortSignal
		timeout?: number
	},
) => Promise<AnthropicMessage>

/**
 * The slice of `@anthropic-ai/sdk`'s client this adapter calls, typed by its
 * shape so the library builds without the SDK. A client of the project's gets
 * no refusal fallback: Bedrock, Vertex AI and Foundry answer 400 to it.
 */
export type AnthropicClientLike = {
	messages: {
		create: CreateMessage
	}
}

/** The client this adapter builds, always for Anthropic's own API. */
type AnthropicSdkClient = AnthropicClientLike & {
	beta: AnthropicClientLike
}

/** Tokens of every model that ran: a declined one reports, and may bill, its own. */
function usageOf({ iterations, ...answered }: AnthropicMessage['usage']) {
	const attempts = iterations?.length
		? iterations
		: [
				answered,
			]

	return {
		inputTokens: attempts.reduce(
			(sum, { input_tokens }) => sum + input_tokens,
			0,
		),
		outputTokens: attempts.reduce(
			(sum, { output_tokens }) => sum + output_tokens,
			0,
		),
	}
}

/** One Messages API call, its answer held to the schema by `output_config.format`. */
export function anthropicProvider(
	options: ProviderOptions<AnthropicClientLike>,
): AiProvider {
	const sdkClientOf = lazyClient<AnthropicSdkClient>(undefined, async () => {
		let sdk: {
			default: new (config: Record<string, unknown>) => AnthropicSdkClient
		}

		try {
			// A literal inside a try: bundled when installed, a run-time miss when not.
			sdk = await import('@anthropic-ai/sdk' as string)
		} catch (error) {
			throw sdkMissing('anthropic', '@anthropic-ai/sdk', error)
		}

		return new sdk.default({
			apiKey: options.apiKey,
			maxRetries: 0,
		})
	})

	return {
		async generate(request, signal) {
			const { messages } = options.client ?? (await sdkClientOf()).beta
			const body = {
				max_tokens: request.maxOutputTokens,
				messages: [
					{
						content: request.user,
						role: 'user',
					},
				],
				model: options.model,
				output_config: {
					...(request.effort && {
						effort: request.effort,
					}),
					format: {
						schema: request.schema,
						type: 'json_schema',
					},
				},
				system: request.system,
				...(!options.client && {
					betas: [
						FALLBACK_BETA,
					],
					fallbacks: 'default',
				}),
			}
			let message: AnthropicMessage

			try {
				message = await messages.create(body, {
					signal,
					// Its own, the SDK refuses a long answer without streaming.
					timeout: request.timeoutMilliseconds,
				})
			} catch (error) {
				throw providerFailure('anthropic', error)
			}

			const answer = {
				model: message.model ?? options.model,
				text: message.content
					.filter((block) => block.type === 'text')
					.map((block) => block.text ?? '')
					.join(''),
				usage: usageOf(message.usage),
			}

			if (message.stop_reason === 'refusal') {
				return {
					...answer,
					detail: message.stop_details?.category ?? 'no category',
					finish: 'refused',
				}
			}

			if (
				message.stop_reason === 'max_tokens' ||
				message.stop_reason === 'model_context_window_exceeded'
			) {
				return {
					...answer,
					detail: message.stop_reason,
					finish: 'truncated',
				}
			}

			return {
				...answer,
				finish: 'complete',
			}
		},
		model: options.model,
		name: 'anthropic',
		async ready() {
			if (!options.client) {
				await sdkClientOf()
			}
		},
	}
}
