import { describe, expect, it } from 'vitest'

import { MemoryAiBudget, StoreAiBudget } from '@/ai.budget.js'
import { counterStore } from '@/ai.fixture.js'

const DAY = 86_400_000

describe.each([
	[
		'memory',
		(limit: number, now: () => number) => new MemoryAiBudget(limit, now),
	],
	[
		'store',
		(limit: number, now: () => number) => {
			const store = counterStore()

			return new StoreAiBudget(() => store, 'writer', limit, now)
		},
	],
])('the daily ceiling in %s', (_, create) => {
	it('books a reservation, so two calls at once never pass the limit', async () => {
		const budget = create(10_000, () => 0)

		expect(await budget.reserve(6000)).toBeDefined()
		expect(await budget.reserve(6000)).toBeUndefined()
		expect(await budget.reserve(4000)).toBeDefined()
	})

	it('gives back what a call did not spend and charges what it spent beyond', async () => {
		const budget = create(10_000, () => 0)

		const first = await budget.reserve(8000)

		await first?.settle(2000)

		const second = await budget.reserve(8000)

		expect(second).toBeDefined()
		await second?.settle(9000)
		expect(await budget.reserve(1000)).toBeUndefined()
	})

	it('settles a call that crossed midnight on its own day', async () => {
		let now = 0
		const budget = create(20_000, () => now)
		const yesterday = await budget.reserve(16_000)

		now = DAY
		expect(await budget.reserve(20_000)).toBeDefined()
		await yesterday?.settle(1000)
		expect(await budget.reserve(1000)).toBeUndefined()
	})
})

it('counts each role apart in the same store', async () => {
	const store = counterStore()
	const writer = new StoreAiBudget(() => store, 'writer', 1000)
	const translator = new StoreAiBudget(() => store, 'translator', 1000)

	expect(await writer.reserve(1000)).toBeDefined()
	expect(await writer.reserve(1000)).toBeUndefined()
	expect(await translator.reserve(1000)).toBeDefined()
})
