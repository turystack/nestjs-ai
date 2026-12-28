import {
	type CircuitBreakerInstance,
	createCircuitBreaker,
	ResilienceCircuitOpenError,
	ResilienceTimeoutError,
	retry,
	withTimeout,
} from '@turystack/nestjs-resilience'

import {
	AiCircuitOpenError,
	AiConfigError,
	AiError,
	AiInvalidOutputError,
	AiOutputTruncatedError,
	AiRefusedError,
	AiTimeoutError,
} from '@/ai.errors.js'
import { isPositiveInteger } from '@/ai.numbers.js'

/** How the calls of one role are retried, timed out and cut off. */
export type AiResilienceOptions = {
	/** Attempts per call, the first included. Default 3. */
	attempts?: number
	/** First backoff, doubled per attempt, with full jitter. Default 500. */
	baseDelayMilliseconds?: number
	/**
	 * The time the worker can give one call. Set, the boot fails when the worst
	 * case — {@link aiCallTimeBudget} — passes it, instead of a function
	 * killed halfway through a retry.
	 */
	budgetMilliseconds?: number
	/** Consecutive failures that open the role's circuit. Default 5. */
	failureThreshold?: number
	/** Longest backoff. A `retry-after` past it ends the call. Default 8 000. */
	maxDelayMilliseconds?: number
	/** How long an open circuit refuses before a trial call. Default 30 000. */
	resetAfterMilliseconds?: number
	/** One attempt's ceiling; the request is aborted past it. Default 60 000. */
	timeoutMilliseconds?: number
}

export type AiResilience = Required<
	Omit<AiResilienceOptions, 'budgetMilliseconds'>
>

/**
 * The role's options over the defaults, checked at boot.
 *
 * @throws {AiConfigError} on a number that is not a positive integer, or when the worst case of one call passes `budgetMilliseconds`.
 */
export function resilienceOf(
	role: string,
	{ budgetMilliseconds, ...options }: AiResilienceOptions = {},
): AiResilience {
	const resilience: AiResilience = {
		attempts: options.attempts ?? 3,
		baseDelayMilliseconds: options.baseDelayMilliseconds ?? 500,
		failureThreshold: options.failureThreshold ?? 5,
		maxDelayMilliseconds: options.maxDelayMilliseconds ?? 8000,
		resetAfterMilliseconds: options.resetAfterMilliseconds ?? 30_000,
		timeoutMilliseconds: options.timeoutMilliseconds ?? 60_000,
	}

	for (const [option, value] of Object.entries({
		...resilience,
		budgetMilliseconds,
	})) {
		// No wait between attempts is a choice; no attempt is a mistake.
		const isNoWait = value === 0 && option.endsWith('DelayMilliseconds')

		if (!isNoWait && !isPositiveInteger(value)) {
			throw new AiConfigError(
				`role "${role}": resilience.${option} is a positive integer`,
			)
		}
	}

	const worstCase = aiCallTimeBudget(resilience)

	if (budgetMilliseconds !== undefined && worstCase > budgetMilliseconds) {
		throw new AiConfigError(
			`role "${role}": one call may take ${worstCase} ms, past budgetMilliseconds ${budgetMilliseconds} — lower timeoutMilliseconds, attempts or maxDelayMilliseconds, or give the worker more time`,
		)
	}

	return resilience
}

/** The longest one call can take: every attempt timing out, every wait at its ceiling. */
export function aiCallTimeBudget(resilience: AiResilience): number {
	return (
		resilience.attempts * resilience.timeoutMilliseconds +
		(resilience.attempts - 1) * resilience.maxDelayMilliseconds
	)
}

const isRetryable = (error: unknown) =>
	error instanceof AiError && error.retryable

/** The provider answered, only not what was asked: its health is not in question. */
const isAnswered = (error: unknown) =>
	error instanceof AiInvalidOutputError ||
	error instanceof AiOutputTruncatedError ||
	error instanceof AiRefusedError

/**
 * The circuit of one role. Only what says the provider is unwell opens it —
 * a 5xx, a 429, a timeout, the network; a 400 is the request's fault, and must
 * not cut the others off. One per role, so a long answer that times out never
 * stops the short ones of another role.
 */
export function aiCircuit(
	role: string,
	resilience: AiResilience,
): CircuitBreakerInstance {
	return createCircuitBreaker(`ai:${role}`, {
		failOn: isRetryable,
		failureThreshold: resilience.failureThreshold,
		resetTimeout: resilience.resetAfterMilliseconds,
	})
}

/** Backoff with full jitter, never shorter than what the provider asked for. */
export function retryDelay(
	error: unknown,
	attempt: number,
	{ baseDelayMilliseconds, maxDelayMilliseconds }: AiResilience,
): number {
	const backoff =
		Math.random() *
		Math.min(maxDelayMilliseconds, baseDelayMilliseconds * 2 ** (attempt - 1))
	const asked =
		error instanceof AiError ? error.retryAfterMilliseconds : undefined

	return Math.max(backoff, asked ?? 0)
}

type Outcome<T> =
	| {
			answered: unknown
	  }
	| {
			value: T
	  }

/**
 * Runs `call` with a timeout per attempt, behind the role's circuit, retried
 * while the error says another attempt can succeed.
 */
export async function withResilience<T>(
	role: string,
	circuit: CircuitBreakerInstance,
	resilience: AiResilience,
	call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const attemptOnce = async (): Promise<Outcome<T>> => {
		let signal: AbortSignal | undefined

		try {
			return {
				value: await withTimeout(
					(timeoutSignal) => {
						signal = timeoutSignal

						return call(timeoutSignal)
					},
					resilience.timeoutMilliseconds,
					`ai:${role}`,
				),
			}
		} catch (error) {
			// An adapter that rejects on the abort may win the race: the signal
			// says it was our timeout.
			if (
				error instanceof ResilienceTimeoutError ||
				signal?.reason instanceof ResilienceTimeoutError
			) {
				throw new AiTimeoutError(
					`role "${role}": no answer within ${resilience.timeoutMilliseconds} ms`,
					error,
				)
			}

			if (isAnswered(error)) {
				return {
					answered: error,
				}
			}

			throw error
		}
	}

	return retry(
		async () => {
			let outcome: Outcome<T>

			try {
				outcome = await circuit.execute(attemptOnce)
			} catch (error) {
				throw error instanceof ResilienceCircuitOpenError
					? new AiCircuitOpenError(role)
					: error
			}

			if ('answered' in outcome) {
				throw outcome.answered
			}

			return outcome.value
		},
		{
			attempts: resilience.attempts,
			delayFor: (error, attempt) => retryDelay(error, attempt, resilience),
			maxDelay: resilience.maxDelayMilliseconds,
			retryOn: isRetryable,
		},
	)
}
