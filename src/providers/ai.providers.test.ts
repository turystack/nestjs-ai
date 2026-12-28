import { describe, expect, it, vi } from 'vitest'

import type { AiProviderRequest } from '@/ai.types.js'

import { anthropicProvider } from '@/providers/anthropic.provider.js'
import { geminiProvider } from '@/providers/gemini.provider.js'
import { openAiProvider } from '@/providers/openai.provider.js'

// No SDK is installed: each import fails, as in an app that left it out.
vi.mock('@anthropic-ai/sdk', () => {
	throw new Error('Cannot find package')
})
vi.mock('@google/genai', () => {
	throw new Error('Cannot find package')
})
vi.mock('openai', () => {
	throw new Error('Cannot find package')
})

const REQUEST: AiProviderRequest = {
	effort: 'low',
	maxOutputTokens: 500,
	schema: {
		type: 'object',
	},
	system: 'rules',
	timeoutMilliseconds: 9000,
	user: 'data',
}
const { signal } = new AbortController()

describe('anthropic', () => {
	const message = {
		content: [
			{
				type: 'thinking',
			},
			{
				text: '{"a":',
				type: 'text',
			},
			{
				text: '1}',
				type: 'text',
			},
		],
		model: 'claude-answered',
		stop_reason: 'end_turn',
		usage: {
			input_tokens: 7,
			output_tokens: 3,
		},
	}
	const ask = async (
		answer: Partial<typeof message> & Record<string, unknown> = {},
		request = REQUEST,
	) => {
		const create = vi.fn(async () => ({
			...message,
			...answer,
		}))
		const result = await anthropicProvider({
			client: {
				messages: {
					create,
				},
			},
			model: 'claude-x',
		}).generate(request, signal)

		return {
			create,
			result,
		}
	}

	it('sends one message held to the schema, and reads its text', async () => {
		const { create, result } = await ask()

		expect(create).toHaveBeenCalledWith(
			{
				max_tokens: 500,
				messages: [
					{
						content: 'data',
						role: 'user',
					},
				],
				model: 'claude-x',
				output_config: {
					effort: 'low',
					format: {
						schema: {
							type: 'object',
						},
						type: 'json_schema',
					},
				},
				system: 'rules',
			},
			{
				signal,
				timeout: 9000,
			},
		)
		expect(result).toEqual({
			finish: 'complete',
			model: 'claude-answered',
			text: '{"a":1}',
			usage: {
				inputTokens: 7,
				outputTokens: 3,
			},
		})
	})

	it('sends no effort when the role has none', async () => {
		const { create } = await ask(
			{},
			{
				...REQUEST,
				effort: undefined,
			},
		)

		expect(create.mock.calls[0]).not.toHaveProperty('0.output_config.effort')
	})

	it('sends no refusal fallback through a client of the project', async () => {
		const { create } = await ask()

		expect(create.mock.calls[0]).not.toHaveProperty('0.fallbacks')
	})

	it('adds up every model a refusal fallback ran', async () => {
		const { result } = await ask({
			usage: {
				input_tokens: 412,
				iterations: [
					{
						input_tokens: 535,
						output_tokens: 900,
					},
					{
						input_tokens: 412,
						output_tokens: 264,
					},
				],
				output_tokens: 264,
			},
		} as never)

		expect(result.usage).toEqual({
			inputTokens: 947,
			outputTokens: 1164,
		})
	})

	it.each([
		[
			{
				stop_details: {
					category: 'bio',
				},
				stop_reason: 'refusal',
			},
			'refused',
			'bio',
		],
		[
			{
				stop_reason: 'refusal',
			},
			'refused',
			'no category',
		],
		[
			{
				stop_reason: 'max_tokens',
			},
			'truncated',
			'max_tokens',
		],
		[
			{
				stop_reason: 'model_context_window_exceeded',
			},
			'truncated',
			'model_context_window_exceeded',
		],
	])('reads %o as %s', async (answer, finish, detail) => {
		expect((await ask(answer)).result).toMatchObject({
			detail,
			finish,
			usage: {
				inputTokens: 7,
			},
		})
	})
})

describe('openai', () => {
	const response = {
		model: 'gpt-answered',
		output: [
			{
				type: 'reasoning',
			},
			{
				content: [
					{
						text: '{"a":1}',
						type: 'output_text',
					},
				],
				type: 'message',
			},
		],
		status: 'completed',
		usage: {
			input_tokens: 7,
			output_tokens: 3,
		},
	}
	const ask = async (answer: Record<string, unknown> = {}) => {
		const create = vi.fn(async () => ({
			...response,
			...answer,
		}))
		const result = await openAiProvider({
			client: {
				responses: {
					create,
				},
			},
			model: 'gpt-x',
		}).generate(REQUEST, signal)

		return {
			create,
			result,
		}
	}

	it('sends one response held to a strict schema, stored nowhere', async () => {
		const { create, result } = await ask()

		expect(create).toHaveBeenCalledWith(
			{
				input: [
					{
						content: 'data',
						role: 'user',
					},
				],
				instructions: 'rules',
				max_output_tokens: 500,
				model: 'gpt-x',
				reasoning: {
					effort: 'low',
				},
				store: false,
				text: {
					format: {
						name: 'answer',
						schema: {
							type: 'object',
						},
						strict: true,
						type: 'json_schema',
					},
				},
			},
			{
				signal,
				timeout: 9000,
			},
		)
		expect(result).toEqual({
			finish: 'complete',
			model: 'gpt-answered',
			text: '{"a":1}',
			usage: {
				inputTokens: 7,
				outputTokens: 3,
			},
		})
	})

	it.each([
		[
			{
				output: [
					{
						content: [
							{
								refusal: 'I cannot',
								type: 'refusal',
							},
						],
						type: 'message',
					},
				],
			},
			'refused',
			'I cannot',
		],
		[
			{
				incomplete_details: {
					reason: 'content_filter',
				},
				status: 'incomplete',
			},
			'refused',
			'content_filter',
		],
		[
			{
				incomplete_details: {
					reason: 'max_output_tokens',
				},
				status: 'incomplete',
			},
			'truncated',
			'max_output_tokens',
		],
	])('reads %o as %s', async (answer, finish, detail) => {
		expect((await ask(answer)).result).toMatchObject({
			detail,
			finish,
		})
	})

	it('takes a failed response for a failure to try again', async () => {
		await expect(
			ask({
				error: {
					code: 'server_error',
					message: 'oops',
				},
				status: 'failed',
			}),
		).rejects.toMatchObject({
			detail: 'openai: server_error oops',
			retryable: true,
		})
	})
})

describe('openai, with fields left out', () => {
	const ask = (response: Record<string, unknown>) =>
		openAiProvider({
			client: {
				responses: {
					create: async () => response,
				},
			},
			model: 'gpt-x',
		}).generate(REQUEST, signal)

	it('answers empty text and no usage, under the model it asked for', async () => {
		await expect(ask({})).resolves.toEqual({
			finish: 'complete',
			model: 'gpt-x',
			text: '',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
			},
		})
	})

	it('reads no text from a message with no content, nor from a part with none', async () => {
		await expect(
			ask({
				output: [
					{
						type: 'message',
					},
					{
						content: [
							{
								type: 'output_text',
							},
							{
								text: 'read',
								type: 'output_text',
							},
						],
						type: 'message',
					},
				],
			}),
		).resolves.toMatchObject({
			text: 'read',
		})
	})

	it('takes a failure that says nothing for one to try again', async () => {
		await expect(
			ask({
				status: 'failed',
			}),
		).rejects.toMatchObject({
			detail: 'openai: no code',
			retryable: true,
		})
	})
})

describe('gemini', () => {
	const response = {
		candidates: [
			{
				content: {
					parts: [
						{
							text: 'let me think',
							thought: true,
						},
						{
							text: '{"a":1}',
						},
					],
				},
				finishReason: 'STOP',
			},
		],
		modelVersion: 'gemini-answered',
		usageMetadata: {
			candidatesTokenCount: 3,
			promptTokenCount: 7,
			thoughtsTokenCount: 20,
		},
	}
	const ask = async (answer: Record<string, unknown> = {}) => {
		const generateContent = vi.fn(async () => ({
			...response,
			...answer,
		}))
		const result = await geminiProvider({
			client: {
				models: {
					generateContent,
				},
			},
			model: 'gemini-x',
		}).generate(REQUEST, signal)

		return {
			generateContent,
			result,
		}
	}

	it('sends one request held to the schema, and bills the thinking', async () => {
		const { generateContent, result } = await ask()

		expect(generateContent).toHaveBeenCalledWith({
			config: {
				abortSignal: signal,
				maxOutputTokens: 500,
				responseJsonSchema: {
					type: 'object',
				},
				responseMimeType: 'application/json',
				systemInstruction: 'rules',
				thinkingConfig: {
					thinkingLevel: 'LOW',
				},
			},
			contents: [
				{
					parts: [
						{
							text: 'data',
						},
					],
					role: 'user',
				},
			],
			model: 'gemini-x',
		})
		expect(result).toEqual({
			finish: 'complete',
			model: 'gemini-answered',
			text: '{"a":1}',
			usage: {
				inputTokens: 7,
				outputTokens: 23,
			},
		})
	})

	it.each([
		[
			{
				candidates: [],
				promptFeedback: {
					blockReason: 'SAFETY',
				},
			},
			'refused',
			'SAFETY',
		],
		[
			{
				candidates: [
					{
						finishReason: 'RECITATION',
					},
				],
			},
			'refused',
			'RECITATION',
		],
		[
			{
				candidates: [
					{
						finishReason: 'MAX_TOKENS',
					},
				],
			},
			'truncated',
			'MAX_TOKENS',
		],
	])('reads %o as %s', async (answer, finish, detail) => {
		expect((await ask(answer)).result).toMatchObject({
			detail,
			finish,
		})
	})
})

describe('gemini, with fields left out', () => {
	const ask = (response: Record<string, unknown>) =>
		geminiProvider({
			client: {
				models: {
					generateContent: async () => response,
				},
			},
			model: 'gemini-x',
		}).generate(REQUEST, signal)

	it('answers empty text and no usage, under the model it asked for', async () => {
		await expect(ask({})).resolves.toEqual({
			finish: 'complete',
			model: 'gemini-x',
			text: '',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
			},
		})
	})

	it('bills the prompt and the answer when the thinking is not reported', async () => {
		await expect(
			ask({
				candidates: [
					{
						content: {
							parts: [
								{},
								{
									text: 'read',
								},
							],
						},
					},
				],
				usageMetadata: {
					candidatesTokenCount: 3,
					promptTokenCount: 7,
				},
			}),
		).resolves.toMatchObject({
			text: 'read',
			usage: {
				inputTokens: 7,
				outputTokens: 3,
			},
		})
	})
})

describe('every adapter', () => {
	const failing = async () => {
		throw Object.assign(new Error('slow down'), {
			headers: {
				'retry-after': '2',
			},
			status: 429,
		})
	}

	it.each([
		anthropicProvider({
			client: {
				messages: {
					create: failing,
				},
			},
			model: 'x',
		}),
		openAiProvider({
			client: {
				responses: {
					create: failing,
				},
			},
			model: 'x',
		}),
		geminiProvider({
			client: {
				models: {
					generateContent: failing,
				},
			},
			model: 'x',
		}),
	])(
		'$name classifies what its SDK throws, and is ready with a client given',
		async (provider) => {
			await expect(provider.ready?.()).resolves.toBeUndefined()
			await expect(provider.generate(REQUEST, signal)).rejects.toMatchObject({
				code: 'ai.provider_failed',
				detail: `${provider.name} (429): slow down`,
				retryAfterMilliseconds: 2000,
				retryable: true,
			})
		},
	)

	it.each([
		[
			anthropicProvider,
			'@anthropic-ai/sdk',
		],
		[
			openAiProvider,
			'openai',
		],
		[
			geminiProvider,
			'@google/genai',
		],
	])('names the SDK to install', async (create, packageName) => {
		await expect(
			create({
				apiKey: 'key',
				model: 'x',
			}).ready?.(),
		).rejects.toThrow(`needs ${packageName}`)
	})
})
