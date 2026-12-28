import { expect, it, vi } from 'vitest'

import { anthropicProvider } from '@/providers/anthropic.provider.js'

const { create, sdk } = vi.hoisted(() => ({
	create: vi.fn(async (_body: Record<string, unknown>) => ({
		content: [],
		stop_reason: 'end_turn',
		usage: {
			input_tokens: 1,
			output_tokens: 1,
		},
	})),
	sdk: vi.fn(),
}))

vi.mock('@anthropic-ai/sdk', () => ({
	default: class {
		beta = {
			messages: {
				create,
			},
		}

		constructor(config: unknown) {
			sdk(config)
		}
	},
}))

it('asks for the refusal fallback through the client it builds, once', async () => {
	const provider = anthropicProvider({
		apiKey: 'key',
		model: 'claude-x',
	})

	await provider.ready?.()
	await provider.generate(
		{
			maxOutputTokens: 1,
			schema: {},
			system: '',
			timeoutMilliseconds: 1,
			user: '',
		},
		new AbortController().signal,
	)

	expect(create.mock.calls[0]?.[0]).toMatchObject({
		betas: [
			'server-side-fallback-2026-07-01',
		],
		fallbacks: 'default',
	})
	expect(sdk.mock.calls).toEqual([
		[
			{
				apiKey: 'key',
				maxRetries: 0,
			},
		],
	])
})
