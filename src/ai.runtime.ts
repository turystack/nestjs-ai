import type { CircuitBreakerInstance } from '@turystack/nestjs-resilience'

import { type AiBudget, MemoryAiBudget, StoreAiBudget } from '@/ai.budget.js'
import { DEFAULT_MAX_OUTPUT_TOKENS } from '@/ai.constants.js'
import { AiConfigError } from '@/ai.errors.js'
import { isPositiveInteger } from '@/ai.numbers.js'
import { type AiResilience, aiCircuit, resilienceOf } from '@/ai.resilience.js'
import type {
	AiCounterStore,
	AiEffort,
	AiMetric,
	AiModuleOptions,
	AiProvider,
	AiRoleOptions,
} from '@/ai.types.js'

import { createProvider } from '@/providers/ai.providers.js'

/** One role, ready to answer. */
export type AiRoleRuntime = {
	/** An adapter, or how the role answers without one. */
	answeredBy: AiProvider | 'local' | 'none'
	budget?: AiBudget
	circuit: CircuitBreakerInstance
	effort?: AiEffort
	maxOutputTokens: number
	name: string
	resilience: AiResilience
}

export type AiRuntime = {
	onMetric?: (metric: AiMetric) => void
	roles: ReadonlyMap<string, AiRoleRuntime>
}

const EFFORTS: readonly unknown[] = [
	undefined,
	'high',
	'low',
	'medium',
] satisfies (AiEffort | undefined)[]

/** The options as they run, every role checked: a wrong one fails the boot, not a call. */
export async function createRuntime(
	options: AiModuleOptions,
	store?: () => AiCounterStore,
): Promise<AiRuntime> {
	const roles = new Map(
		Object.entries(options.roles ?? {}).map(([name, role]) => [
			name,
			roleRuntime(name, role, options, store),
		]),
	)

	if (roles.size === 0) {
		throw new AiConfigError('no role was given — name one in roles')
	}

	for (const { answeredBy } of roles.values()) {
		if (typeof answeredBy === 'object') {
			await answeredBy.ready?.()
		}
	}

	return {
		onMetric: options.onMetric,
		roles,
	}
}

function roleRuntime(
	name: string,
	role: AiRoleOptions,
	options: AiModuleOptions,
	store?: () => AiCounterStore,
): AiRoleRuntime {
	const { dailyTokenLimit, effort, maxOutputTokens } = role

	if (
		!isPositiveInteger(dailyTokenLimit) ||
		!isPositiveInteger(maxOutputTokens)
	) {
		throw new AiConfigError(
			`role "${name}": dailyTokenLimit and maxOutputTokens are positive integers`,
		)
	}

	if (!EFFORTS.includes(effort)) {
		throw new AiConfigError(
			`role "${name}": effort "${effort}" is not one of low, medium, high`,
		)
	}

	const resilience = resilienceOf(name, role.resilience)

	return {
		answeredBy: answeredBy(name, role, options),
		...(dailyTokenLimit !== undefined && {
			budget: store
				? new StoreAiBudget(store, name, dailyTokenLimit)
				: new MemoryAiBudget(dailyTokenLimit),
		}),
		circuit: aiCircuit(name, resilience),
		effort,
		maxOutputTokens: maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
		name,
		resilience,
	}
}

function answeredBy(
	name: string,
	{ model, provider }: AiRoleOptions,
	{ apiKeys = {}, clients = {} }: AiModuleOptions,
): AiRoleRuntime['answeredBy'] {
	if (typeof provider === 'object' && provider !== null) {
		return provider
	}

	// It comes from the environment: the type is a promise, not a check.
	const selected = String(provider ?? '')
		.trim()
		.toLowerCase()

	if (selected === 'local' || selected === 'none') {
		return selected
	}

	return createProvider({
		apiKeys,
		clients,
		model,
		provider: selected,
		role: name,
	})
}
