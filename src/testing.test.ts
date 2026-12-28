import { expect, it } from 'vitest'

import { scriptedAiProvider } from '@/testing.js'

const request = {
	maxOutputTokens: 1,
	schema: {},
	system: '',
	timeoutMilliseconds: 1,
	user: 'hello',
}
const { signal } = new AbortController()

it('answers in order, throws what it is told to, and fails past the script', async () => {
	const provider = scriptedAiProvider([
		({ user }) => ({
			user,
		}),
		new Error('down'),
	])

	await expect(provider.generate(request, signal)).resolves.toMatchObject({
		text: '{"user":"hello"}',
	})
	await expect(provider.generate(request, signal)).rejects.toThrow('down')
	await expect(provider.generate(request, signal)).rejects.toThrow(
		'call 3 has no answer',
	)
	expect(provider.requests).toHaveLength(3)
})
