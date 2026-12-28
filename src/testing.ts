import type { AiProvider, AiProviderRequest, AiUsage } from '@/ai.types.js'

/** One answer: a value, an error to throw, or a function of the request. */
export type ScriptedAiAnswer =
	| Error
	| ((request: AiProviderRequest) => unknown)
	| Record<string, unknown>

/** A provider that answers from a script and keeps what it was asked. */
export type ScriptedAiProvider = AiProvider & {
	readonly requests: readonly AiProviderRequest[]
}

/**
 * An `AiProvider` for tests: each call takes the next answer, in order, and one
 * call too many fails. Pass it as a role's `provider`; the schema, the review,
 * the retries and the ceiling run as they do with a real one.
 *
 * @example
 * const writer = scriptedAiProvider([{ title: 'Wind', body: '…' }])
 *
 * AiModule.register({ roles: { writer: { provider: writer } } })
 */
export function scriptedAiProvider(
	answers: readonly ScriptedAiAnswer[],
	{
		model = 'scripted',
		usage = {
			inputTokens: 0,
			outputTokens: 0,
		},
	}: {
		model?: string
		/** What each answer reports to have spent. */
		usage?: AiUsage
	} = {},
): ScriptedAiProvider {
	const requests: AiProviderRequest[] = []

	return {
		async generate(request) {
			const answer = answers[requests.length]

			requests.push(request)

			if (answer === undefined) {
				throw new Error(
					`scriptedAiProvider: call ${requests.length} has no answer`,
				)
			}

			if (answer instanceof Error) {
				throw answer
			}

			return {
				finish: 'complete',
				model,
				text: JSON.stringify(
					typeof answer === 'function' ? answer(request) : answer,
				),
				usage,
			}
		},
		model,
		name: 'scripted',
		requests,
	}
}
