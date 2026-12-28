import { type DynamicModule, Module } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { ConfigService } from '@turystack/nestjs-config'

import { AI_RUNTIME } from '@/ai.constants.js'
import { AiConfigError } from '@/ai.errors.js'
import { type AiRuntime, createRuntime } from '@/ai.runtime.js'
import { AiService } from '@/ai.service.js'
import type { AiCounterStore, AiModuleOptions } from '@/ai.types.js'

@Module({})
export class AiModule {
	/**
	 * Registers {@link AiService} globally, in the app that calls a model —
	 * the workers. Every role is checked at boot: its provider, its model, its
	 * key and its SDK.
	 */
	static register(
		options: AiModuleOptions | ((config: ConfigService) => AiModuleOptions),
	): DynamicModule {
		return {
			exports: [
				AiService,
			],
			global: true,
			module: AiModule,
			providers: [
				{
					inject: [
						ModuleRef,
						{
							optional: true,
							token: ConfigService,
						},
					],
					provide: AI_RUNTIME,
					useFactory: (
						moduleRef: ModuleRef,
						config?: ConfigService,
					): Promise<AiRuntime> => {
						const resolved = AiModule._resolveOptions(options, config)

						return createRuntime(
							resolved,
							resolved.store && AiModule._storeOf(moduleRef, resolved.store),
						)
					},
				},
				AiService,
			],
		}
	}

	private static _resolveOptions(
		options: AiModuleOptions | ((config: ConfigService) => AiModuleOptions),
		config?: ConfigService,
	): AiModuleOptions {
		if (typeof options !== 'function') {
			return options
		}

		if (!config) {
			throw new AiConfigError(
				'register((config) => ...) needs ConfigModule (@turystack/nestjs-config)',
			)
		}

		return options(config)
	}

	/** Looked up on first use: its module may boot after this one. */
	private static _storeOf(
		moduleRef: ModuleRef,
		store: NonNullable<AiModuleOptions['store']>,
	): () => AiCounterStore {
		return () => {
			try {
				return moduleRef.get(store as never, {
					strict: false,
				}) as AiCounterStore
			} catch (error) {
				throw new AiConfigError(
					`store: ${store.name} is not provided — register its module in this app`,
					error,
				)
			}
		}
	}
}
