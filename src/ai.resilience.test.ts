import { afterEach, describe, expect, it, vi } from 'vitest'

import { AiProviderError } from '@/ai.errors.js'
import { resilienceOf, retryDelay } from '@/ai.resilience.js'

const resilience = resilienceOf('writer')

afterEach(() => {
	vi.restoreAllMocks()
})

describe('retryDelay', () => {
	it('doubles from 500 ms up to 8 s, with full jitter', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5)

		expect(
			[
				1,
				2,
				10,
			].map((attempt) => retryDelay(new Error(), attempt, resilience)),
		).toEqual([
			250,
			500,
			4000,
		])
	})

	it('waits at least what the provider asked for', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0)

		expect(
			retryDelay(
				new AiProviderError('429', true, {
					retryAfterMilliseconds: 3000,
				}),
				1,
				resilience,
			),
		).toBe(3000)
	})
})
