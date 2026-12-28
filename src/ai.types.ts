import type { z } from 'zod'

import type { AiResilienceOptions } from '@/ai.resilience.js'

import type { AiProviderClients } from '@/providers/ai.providers.js'

/** The providers `AiModule` builds by name. */
export const AI_PROVIDER_NAMES = [
	'anthropic',
	'openai',
	'gemini',
] as const

/** One provider `AiModule` builds by name. */
export type AiProviderName = (typeof AI_PROVIDER_NAMES)[number]

/**
 * How much the model thinks before it answers — the one knob the providers
 * still share. Left out, nothing is sent and the model uses its own default;
 * leave it out for a model that takes no effort, which answers 400.
 */
export type AiEffort = 'high' | 'low' | 'medium'

/** A JSON Schema, in the subset the three providers accept. */
export type AiJsonSchema = Readonly<Record<string, unknown>>

/** Tokens spent, as the provider bills them. */
export type AiUsage = {
	inputTokens: number
	outputTokens: number
}

/** What an adapter sends. */
export type AiProviderRequest = {
	effort?: AiEffort
	maxOutputTokens: number
	/** The answer's format. */
	schema: AiJsonSchema
	system: string
	/** One attempt's ceiling, for an SDK with a clock of its own. */
	timeoutMilliseconds: number
	user: string
}

/** What an adapter got back. A refusal or a cut is an answer too: it was billed. */
export type AiProviderAnswer = {
	/** Why it was refused or cut, in the provider's words. */
	detail?: string
	finish: 'complete' | 'refused' | 'truncated'
	/** The model that answered; a refusal fallback may differ from the one asked. */
	model: string
	/** The raw text, JSON when `complete`. */
	text: string
	usage: AiUsage
}

/**
 * The port every adapter implements: one request, one answer. It throws an
 * `AiProviderError` when the provider fails; retries, the timeout, the
 * circuit, the schema and the ceiling belong to `AiService`.
 */
export interface AiProvider {
	/** The model id asked for. */
	readonly model: string
	/** For metrics and logs: `anthropic`, `openai`, `gemini`. */
	readonly name: string
	generate(
		request: AiProviderRequest,
		signal: AbortSignal,
	): Promise<AiProviderAnswer>
	/** Checked once at boot: throws when the provider cannot be called. */
	ready?(): Promise<void>
}

/** Who answers for a role, and within which limits. */
export type AiRoleOptions = {
	/** Tokens per day, shared by every process when the module has a `store`. */
	dailyTokenLimit?: number
	effort?: AiEffort
	/** Ceiling of one answer, thinking included. Default 16 000. */
	maxOutputTokens?: number
	/** The provider's model id. Required for a provider given by name. */
	model?: string
	/**
	 * `anthropic`, `openai` or `gemini`; `local` answers with each call's own
	 * `local` function, with no provider, key or cost; `none` turns the role
	 * off. An `AiProvider` object plugs in an adapter of your own.
	 */
	provider: AiProvider | AiProviderName | 'local' | 'none'
	resilience?: AiResilienceOptions
}

/** The slice of `CacheService` (`@turystack/nestjs-cache`) the shared ceiling counts with. */
export type AiCounterStore = {
	decrement(key: string): Promise<number>
	increment(
		key: string,
		options?: {
			expiry?: 'always' | 'on-create'
			timeToLiveSeconds?: number
		},
	): Promise<number>
}

/** One call to a provider, its retries included: what it cost and how it ended. */
export type AiMetric = {
	/** Attempts made, the first included. */
	attempts: number
	durationMilliseconds: number
	inputTokens: number
	model: string
	/** `answered`, or the code of the error (`ai.refused`, `ai.timeout`…). */
	outcome: string
	outputTokens: number
	provider: string
	role: string
	step: 'review' | 'rewrite' | 'write'
}

/** Options of `AiModule.register`. */
export type AiModuleOptions = {
	/** One key per provider; only the ones the roles use are required. */
	apiKeys?: Partial<Record<AiProviderName, string | undefined>>
	/** A client of your own per provider (a proxy, Bedrock, Azure, Vertex AI): the key becomes optional, and `anthropic` sends no refusal fallback. */
	clients?: AiProviderClients
	/** Every call to a provider, for the project's metrics. What it throws is ignored. */
	onMetric?: (metric: AiMetric) => void
	/** Who answers for each role. The names are the project's. */
	roles: Readonly<Record<string, AiRoleOptions>>
	/** The class that counts across processes — `CacheService`. Without it each process counts its own. */
	store?: abstract new (
		...args: never[]
	) => AiCounterStore
}

/** What a caller may know of a role. */
export type AiRole = {
	/**
	 * The longest one call can take with its retries, in milliseconds. A
	 * reviewed `generate` makes up to `2 × (maxRewrites + 1)` calls.
	 */
	callTimeBudgetMilliseconds: number
	/** `false` when its provider is `none`. */
	enabled: boolean
	/** The model id — part of the key of a cached answer. */
	model: string
	name: string
	provider: string
}

/** The second opinion of a `generate`: who gives it and what it looks for. */
export type AiReviewOptions = {
	role: string
	/** What makes an answer wrong. The answer's format and the input reach the reviewer by themselves. */
	system: string
}

/** One request of `AiService.generate`. */
export type AiGenerateOptions<Schema extends z.ZodType, Input> = {
	/** Rules in code, free of charge: the problems found, or none. Runs before `review`. */
	check?: (
		data: z.output<Schema>,
	) => Promise<readonly string[]> | readonly string[]
	/** Tokens the answer is expected to take, reserved from `dailyTokenLimit`. Default: `maxOutputTokens`. */
	expectedOutputTokens?: number
	/** The data, anything JSON can carry. It reaches the model as data, apart from the rules. */
	input: Input
	/** The answer of a role whose provider is `local`. */
	local?: (input: Input) => z.input<Schema>
	/** Rewrites after a `check` or a `review` found problems. Default 1. */
	maxRewrites?: number
	/** Left out, one call answers. */
	review?: AiReviewOptions
	role: string
	/** The answer. Every field required (`.nullable()`, never `.optional()`). */
	schema: Schema
	/** The rules. Never put a person's text here: it goes in `input`. */
	system: string
}

/** What `AiService.generate` answers. */
export type AiGenerateResult<Schema extends z.ZodType> = {
	data: z.output<Schema>
	/** The model that wrote `data`. */
	model: string
	/** How many times the answer was written again. */
	rewrites: number
	/** Every call added up: writing, reviewing, rewriting and retries. */
	usage: AiUsage
}
