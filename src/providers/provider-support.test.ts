import { describe, expect, it, vi } from 'vitest'

import { AiRefusedError } from '@/ai.errors.js'

import {
	lazyClient,
	providerFailure,
	retryAfterOf,
} from '@/providers/provider-support.js'

const failure = (fields: Record<string, unknown>) =>
	Object.assign(new Error('failed'), fields)

describe('providerFailure', () => {
	it.each([
		[
			{
				status: 529,
			},
			true,
		],
		[
			{
				status: 400,
			},
			false,
		],
		[
			{
				name: 'APIConnectionError',
			},
			true,
		],
		[
			{
				cause: {
					cause: {
						code: 'ECONNRESET',
					},
				},
			},
			true,
		],
		[
			{
				name: 'TypeError',
			},
			false,
		],
	])('of %o may be tried again: %s', (fields, retryable) => {
		expect(providerFailure('x', failure(fields)).retryable).toBe(retryable)
	})

	it('keeps an error that is already ours, and takes anything thrown', () => {
		const ours = new AiRefusedError('no')

		expect(providerFailure('x', ours)).toBe(ours)
		expect(providerFailure('x', 'text')).toMatchObject({
			detail: 'x: text',
			retryable: false,
		})
	})
})

describe('retryAfterOf', () => {
	const at = Date.parse('2026-01-01T00:00:00Z')

	it.each([
		[
			{
				'retry-after-ms': '250',
			},
			250,
		],
		[
			new Headers({
				'retry-after': '3',
			}),
			3000,
		],
		[
			{
				'retry-after': [
					'1',
				],
			},
			1000,
		],
		[
			{
				'retry-after': 'Thu, 01 Jan 2026 00:00:05 GMT',
			},
			5000,
		],
		[
			{
				'retry-after': '99999',
			},
			600_000,
		],
		[
			{
				'retry-after': 'soon',
			},
			undefined,
		],
		[
			{
				'retry-after': ' ',
			},
			undefined,
		],
		[
			undefined,
			undefined,
		],
	])('of %o is %s', (headers, expected) => {
		expect(
			retryAfterOf(
				{
					headers,
				},
				() => at,
			),
		).toBe(expected)
	})
})

it('creates a client once, and again after a failure', async () => {
	const create = vi
		.fn<() => Promise<string>>()
		.mockRejectedValueOnce(new Error('no'))
		.mockResolvedValue('client')
	const clientOf = lazyClient(undefined, create)

	await expect(clientOf()).rejects.toThrow('no')
	await expect(
		Promise.all([
			clientOf(),
			clientOf(),
		]),
	).resolves.toEqual([
		'client',
		'client',
	])
	expect(create).toHaveBeenCalledTimes(2)
})
