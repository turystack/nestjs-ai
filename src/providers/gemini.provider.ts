import type { AiProvider } from '@/ai.types.js'

import {
	lazyClient,
	type ProviderOptions,
	providerFailure,
	sdkMissing,
} from '@/providers/provider-support.js'

/** The `generateContent` answer, as far as this adapter reads it. */
type GeminiResponse = {
	candidates?: {
		content?: {
			parts?: {
				text?: string
				thought?: boolean
			}[]
		}
		finishReason?: string
	}[]
	modelVersion?: string
	promptFeedback?: {
		blockReason?: string
	}
	usageMetadata?: {
		candidatesTokenCount?: number
		promptTokenCount?: number
		thoughtsTokenCount?: number
	}
}

/** The slice of `@google/genai`'s `GoogleGenAI` this adapter calls, typed by its shape. */
export type GeminiClientLike = {
	models: {
		generateContent(request: Record<string, unknown>): Promise<GeminiResponse>
	}
}

/** Finish reasons that mean the answer was declined, not cut. */
const DECLINED = new Set([
	'BLOCKLIST',
	'IMAGE_SAFETY',
	'LANGUAGE',
	'PROHIBITED_CONTENT',
	'RECITATION',
	'SAFETY',
	'SPII',
])

/** One `generateContent` call, its answer held to the schema by `responseJsonSchema`. */
export function geminiProvider(
	options: ProviderOptions<GeminiClientLike>,
): AiProvider {
	const clientOf = lazyClient(options.client, async () => {
		let sdk: {
			GoogleGenAI: new (config: Record<string, unknown>) => GeminiClientLike
		}

		try {
			// A literal inside a try: bundled when installed, a run-time miss when not.
			sdk = await import('@google/genai' as string)
		} catch (error) {
			throw sdkMissing('gemini', '@google/genai', error)
		}

		return new sdk.GoogleGenAI({
			apiKey: options.apiKey,
			httpOptions: {
				retryOptions: {
					attempts: 1,
				},
			},
		})
	})

	return {
		async generate(request, signal) {
			const client = await clientOf()
			let response: GeminiResponse

			try {
				response = await client.models.generateContent({
					config: {
						abortSignal: signal,
						maxOutputTokens: request.maxOutputTokens,
						responseJsonSchema: request.schema,
						responseMimeType: 'application/json',
						systemInstruction: request.system,
						...(request.effort && {
							thinkingConfig: {
								thinkingLevel: request.effort.toUpperCase(),
							},
						}),
					},
					contents: [
						{
							parts: [
								{
									text: request.user,
								},
							],
							role: 'user',
						},
					],
					model: options.model,
				})
			} catch (error) {
				throw providerFailure('gemini', error)
			}

			const candidate = response.candidates?.[0]
			const finish = candidate?.finishReason
			const usage = response.usageMetadata
			const answer = {
				model: response.modelVersion ?? options.model,
				text: (candidate?.content?.parts ?? [])
					.filter((part) => !part.thought)
					.map((part) => part.text ?? '')
					.join(''),
				usage: {
					inputTokens: usage?.promptTokenCount ?? 0,
					// Thinking is billed as output.
					outputTokens:
						(usage?.candidatesTokenCount ?? 0) +
						(usage?.thoughtsTokenCount ?? 0),
				},
			}
			const declined =
				response.promptFeedback?.blockReason ??
				(finish && DECLINED.has(finish) ? finish : undefined)

			if (declined) {
				return {
					...answer,
					detail: declined,
					finish: 'refused',
				}
			}

			if (finish === 'MAX_TOKENS') {
				return {
					...answer,
					detail: finish,
					finish: 'truncated',
				}
			}

			return {
				...answer,
				finish: 'complete',
			}
		},
		model: options.model,
		name: 'gemini',
		async ready() {
			await clientOf()
		},
	}
}
