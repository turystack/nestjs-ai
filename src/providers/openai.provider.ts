import { AiProviderError } from '@/ai.errors.js'
import type { AiProvider } from '@/ai.types.js'

import {
	lazyClient,
	type ProviderOptions,
	providerFailure,
	sdkMissing,
} from '@/providers/provider-support.js'

/** The Responses API answer, as far as this adapter reads it. */
type OpenAiResponse = {
	error?: {
		code?: string
		message?: string
	} | null
	incomplete_details?: {
		reason?: string
	} | null
	model?: string
	output?: {
		content?: {
			refusal?: string
			text?: string
			type: string
		}[]
		type: string
	}[]
	status?: string
	usage?: {
		input_tokens: number
		output_tokens: number
	}
}

/** The slice of `openai`'s client this adapter calls, typed by its shape. */
export type OpenAiClientLike = {
	responses: {
		create(
			body: Record<string, unknown>,
			options?: {
				signal?: AbortSignal
				timeout?: number
			},
		): Promise<OpenAiResponse>
	}
}

/** One Responses API call, nothing stored, its answer held to a strict schema. */
export function openAiProvider(
	options: ProviderOptions<OpenAiClientLike>,
): AiProvider {
	const clientOf = lazyClient(options.client, async () => {
		let sdk: {
			default: new (config: Record<string, unknown>) => OpenAiClientLike
		}

		try {
			// A literal inside a try: bundled when installed, a run-time miss when not.
			sdk = await import('openai' as string)
		} catch (error) {
			throw sdkMissing('openai', 'openai', error)
		}

		return new sdk.default({
			apiKey: options.apiKey,
			maxRetries: 0,
		})
	})

	return {
		async generate(request, signal) {
			const client = await clientOf()
			let response: OpenAiResponse

			try {
				response = await client.responses.create(
					{
						input: [
							{
								content: request.user,
								role: 'user',
							},
						],
						instructions: request.system,
						max_output_tokens: request.maxOutputTokens,
						model: options.model,
						...(request.effort && {
							reasoning: {
								effort: request.effort,
							},
						}),
						store: false,
						text: {
							format: {
								name: 'answer',
								schema: request.schema,
								strict: true,
								type: 'json_schema',
							},
						},
					},
					{
						signal,
						timeout: request.timeoutMilliseconds,
					},
				)
			} catch (error) {
				throw providerFailure('openai', error)
			}

			if (response.status === 'failed') {
				throw new AiProviderError(
					`openai: ${response.error?.code ?? 'no code'} ${response.error?.message ?? ''}`.trim(),
					true,
				)
			}

			const parts = (response.output ?? [])
				.filter((item) => item.type === 'message')
				.flatMap((item) => item.content ?? [])
			const refusal = parts.find((part) => part.type === 'refusal')
			const reason = response.incomplete_details?.reason ?? 'no reason'
			const answer = {
				model: response.model ?? options.model,
				text: parts
					.filter((part) => part.type === 'output_text')
					.map((part) => part.text ?? '')
					.join(''),
				usage: {
					inputTokens: response.usage?.input_tokens ?? 0,
					outputTokens: response.usage?.output_tokens ?? 0,
				},
			}

			if (refusal || reason === 'content_filter') {
				return {
					...answer,
					detail: refusal?.refusal || reason,
					finish: 'refused',
				}
			}

			if (response.status === 'incomplete') {
				return {
					...answer,
					detail: reason,
					finish: 'truncated',
				}
			}

			return {
				...answer,
				finish: 'complete',
			}
		},
		model: options.model,
		name: 'openai',
		async ready() {
			await clientOf()
		},
	}
}
