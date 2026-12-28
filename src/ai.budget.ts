import { DAY_MILLISECONDS } from '@/ai.constants.js'
import type { AiCounterStore } from '@/ai.types.js'

/** Tokens one step of the shared counter stands for. */
const BLOCK_TOKENS = 1000

const blocksOf = (tokens: number) => Math.ceil(tokens / BLOCK_TOKENS)

/** Room booked for one call. */
export interface AiReservation {
	/** Corrects the booking to what the call did spend, on the day it was made. */
	settle(spentTokens: number): Promise<void>
}

/** A role's daily token ceiling. */
export interface AiBudget {
	/** Books what a call may spend; nothing past the limit. */
	reserve(tokens: number): Promise<AiReservation | undefined>
}

const dayOf = (now: number) => Math.floor(now / DAY_MILLISECONDS)

/** The ceiling of this process alone. */
export class MemoryAiBudget implements AiBudget {
	private _booked = 0
	private _day: number

	constructor(
		private readonly _limit: number,
		private readonly _now: () => number = Date.now,
	) {
		this._day = dayOf(this._now())
	}

	async reserve(tokens: number): Promise<AiReservation | undefined> {
		const day = dayOf(this._now())

		if (day !== this._day) {
			this._day = day
			this._booked = 0
		}

		if (this._booked + tokens > this._limit) {
			return undefined
		}

		this._booked += tokens

		return {
			settle: async (spentTokens) => {
				if (day === this._day) {
					this._booked += spentTokens - tokens
				}
			},
		}
	}
}

/**
 * The ceiling shared by every process, over an atomic counter in blocks of
 * 1 000 tokens, per UTC day: two workers never both take the last room. Near
 * the limit, two at once may both be refused it.
 */
export class StoreAiBudget implements AiBudget {
	constructor(
		private readonly _store: () => AiCounterStore,
		private readonly _role: string,
		private readonly _limit: number,
		private readonly _now: () => number = Date.now,
	) {}

	async reserve(tokens: number): Promise<AiReservation | undefined> {
		const key = `ai:tokens:${this._role}:${dayOf(this._now())}`
		const blocks = blocksOf(tokens)
		const booked = await this._add(key, blocks)

		if (booked * BLOCK_TOKENS > this._limit) {
			await this._add(key, -blocks)

			return undefined
		}

		return {
			settle: async (spentTokens) => {
				await this._add(key, blocksOf(spentTokens) - blocks)
			},
		}
	}

	/** Moves the counter by `blocks`, up or down, and answers where it stopped. */
	private async _add(key: string, blocks: number): Promise<number> {
		let booked = 0

		for (let step = 0; step < Math.abs(blocks); step += 1) {
			booked = await (blocks > 0
				? this._store().increment(key, {
						expiry: 'on-create',
						timeToLiveSeconds: (2 * DAY_MILLISECONDS) / 1000,
					})
				: this._store().decrement(key))
		}

		return booked
	}
}
