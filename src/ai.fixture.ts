import type {
	AiCounterStore,
	AiProvider,
	AiProviderAnswer,
	AiProviderRequest,
} from '@/ai.types.js'

/** An atomic counter in memory, as `CacheService` offers it. */
export function counterStore(): AiCounterStore {
	const counts = new Map<string, number>()
	const add = async (key: string, step: number) => {
		const count = (counts.get(key) ?? 0) + step

		counts.set(key, count)

		return count
	}

	return {
		decrement: (key) => add(key, -1),
		increment: (key) => add(key, 1),
	}
}

export const ANSWER: AiProviderAnswer = {
	finish: 'complete',
	model: 'fake-1',
	text: '{"title":"Wind"}',
	usage: {
		inputTokens: 10,
		outputTokens: 5,
	},
}

/** An adapter that gives `steps` in order, the last one for good. */
export function fakeProvider(
	...steps: (
		| Error
		| Partial<AiProviderAnswer>
		| ((signal: AbortSignal) => Promise<AiProviderAnswer>)
	)[]
): AiProvider & {
	requests: AiProviderRequest[]
} {
	const requests: AiProviderRequest[] = []

	return {
		async generate(request, signal) {
			const step = steps[Math.min(requests.length, steps.length - 1)] ?? {}

			requests.push(request)

			if (step instanceof Error) {
				throw step
			}

			return typeof step === 'function'
				? step(signal)
				: {
						...ANSWER,
						...step,
					}
		},
		model: 'fake-1',
		name: 'fake',
		requests,
	}
}
