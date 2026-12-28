import { type DynamicModule, Global, Injectable, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { ConfigService } from '@turystack/nestjs-config'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { counterStore, fakeProvider } from '@/ai.fixture.js'
import { AiModule } from '@/ai.module.js'
import { AiService } from '@/ai.service.js'
import type { AiModuleOptions, AiProviderName } from '@/ai.types.js'

// The SDK is not installed: its import fails, as in an app that left it out.
vi.mock('@anthropic-ai/sdk', () => {
	throw new Error('Cannot find package')
})

const boot = async (...imports: DynamicModule['imports'] & object) => {
	const app = await Test.createTestingModule({
		imports,
	}).compile()

	return app.get(AiService)
}

const request = {
	expectedOutputTokens: 1,
	input: {},
	role: 'writer',
	schema: z.object({
		title: z.string(),
	}),
	system: '',
}

@Injectable()
class SharedCounter {
	private readonly _store = counterStore()

	decrement(key: string) {
		return this._store.decrement(key)
	}

	increment(key: string) {
		return this._store.increment(key)
	}
}

@Module({
	exports: [
		SharedCounter,
	],
	providers: [
		SharedCounter,
	],
})
class CounterModule {}

describe('AiModule', () => {
	it('serves AiService, over a counter of another module', async () => {
		const service = await boot(
			AiModule.register({
				roles: {
					writer: {
						dailyTokenLimit: 1000,
						provider: fakeProvider({
							usage: {
								inputTokens: 900,
								outputTokens: 0,
							},
						}),
					},
				},
				store: SharedCounter,
			}),
			CounterModule,
		)

		await expect(service.generate(request)).resolves.toBeDefined()
		await expect(service.generate(request)).rejects.toMatchObject({
			code: 'ai.token_limit_exceeded',
		})
	})

	it('names a store nobody provides', async () => {
		const service = await boot(
			AiModule.register({
				roles: {
					writer: {
						dailyTokenLimit: 1000,
						provider: fakeProvider({}),
					},
				},
				store: SharedCounter,
			}),
		)

		await expect(service.generate(request)).rejects.toThrow(
			/SharedCounter is not provided/,
		)
	})

	it('needs ConfigModule for a factory', async () => {
		await expect(
			boot(
				AiModule.register(() => ({
					roles: {},
				})),
			),
		).rejects.toThrow(/ConfigModule/)
	})

	it('reads its options from the ConfigService of the app', async () => {
		const values: Record<string, string> = {
			AI_MODEL: 'gemini-x',
			GEMINI_API_KEY: 'key',
		}
		@Global()
		@Module({
			exports: [
				ConfigService,
			],
			providers: [
				{
					provide: ConfigService,
					useValue: {
						get: (name: string) => values[name],
					},
				},
			],
		})
		class ConfiguredModule {}
		const service = await boot(
			ConfiguredModule,
			AiModule.register((config) => ({
				apiKeys: {
					gemini: config.get('GEMINI_API_KEY') as string,
				},
				clients: {
					gemini: {
						models: {
							generateContent: async () => ({}),
						},
					},
				},
				roles: {
					writer: {
						model: config.get('AI_MODEL') as string,
						provider: 'gemini',
					},
				},
			})),
		)

		expect(service.role('writer')).toMatchObject({
			model: 'gemini-x',
			provider: 'gemini',
		})
	})

	const role = (options: Partial<AiModuleOptions['roles'][string]>) => ({
		roles: {
			writer: {
				model: 'x-1',
				provider: 'anthropic' as const,
				...options,
			},
		},
	})

	it.each<
		[
			string,
			AiModuleOptions,
			RegExp,
		]
	>([
		[
			'no role',
			{
				roles: {},
			},
			/no role was given/,
		],
		[
			'an unknown provider',
			role({
				provider: 'mistral' as AiProviderName,
			}),
			/"mistral" is not one of anthropic, openai, gemini, local, none/,
		],
		[
			'an empty provider',
			role({
				provider: undefined as never,
			}),
			/provider "" is not one of/,
		],
		[
			'no model',
			role({
				model: ' ',
			}),
			/needs a model/,
		],
		[
			'no key',
			role({}),
			/ANTHROPIC_API_KEY/,
		],
		[
			'an SDK that is not installed',
			{
				...role({}),
				apiKeys: {
					anthropic: 'key',
				},
			},
			/needs @anthropic-ai\/sdk — install it/,
		],
		[
			'a ceiling of zero',
			role({
				dailyTokenLimit: 0,
			}),
			/positive integers/,
		],
		[
			'an unknown effort',
			role({
				effort: 'extreme' as never,
			}),
			/effort "extreme" is not one of/,
		],
		[
			'a number of attempts that is not one',
			role({
				resilience: {
					attempts: Number.NaN,
				},
			}),
			/resilience.attempts is a positive integer/,
		],
		[
			'a time budget that is not a number',
			role({
				resilience: {
					budgetMilliseconds: Number.NaN,
				},
			}),
			/resilience.budgetMilliseconds is a positive integer/,
		],
		[
			'a call longer than the worker has',
			role({
				provider: 'local',
				resilience: {
					budgetMilliseconds: 60_000,
				},
			}),
			/may take 196000 ms, past budgetMilliseconds 60000/,
		],
	])('does not boot with %s', async (_, options, message) => {
		await expect(boot(AiModule.register(options))).rejects.toThrow(message)
	})

	it('asks for the key of the providers in use alone', async () => {
		const service = await boot(
			AiModule.register({
				clients: {
					openai: {
						responses: {
							create: async () => ({}),
						},
					},
				},
				roles: {
					off: {
						provider: 'none',
					},
					writer: {
						model: 'gpt-x',
						provider: 'openai',
					},
				},
			}),
		)

		expect(service.role('writer')).toMatchObject({
			model: 'gpt-x',
			provider: 'openai',
		})
	})
})
