import { AiConfigError, AiError, AiProviderError } from '@/ai.errors.js'

/** Statuses another attempt can get past besides the server's own failures: timeout, conflict, rate limit. */
const RETRYABLE_STATUS = new Set([
	408,
	409,
	429,
])

/** A `retry-after` is read up to ten minutes. */
const MAX_RETRY_AFTER_MILLISECONDS = 600_000

type HeaderBag =
	| {
			get(name: string): string | null
	  }
	| Record<string, string | string[] | undefined>

function headerOf(headers: unknown, name: string): string | undefined {
	if (!headers || typeof headers !== 'object') {
		return undefined
	}

	const bag = headers as HeaderBag

	if (typeof bag.get === 'function') {
		return bag.get(name) ?? undefined
	}

	const value = (bag as Record<string, string | string[] | undefined>)[name]

	return Array.isArray(value) ? value[0] : value
}

/** How long a failed response asked to wait: `retry-after-ms`, or `retry-after` in seconds or as a date. */
export function retryAfterOf(
	error: unknown,
	now: () => number = Date.now,
): number | undefined {
	const headers = (
		error as {
			headers?: unknown
		}
	)?.headers
	const raw = headerOf(headers, 'retry-after')?.trim()
	const seconds = raw ? Number(raw) : Number.NaN
	const waits = [
		Number(headerOf(headers, 'retry-after-ms')),
		seconds * 1000,
		raw && Number.isNaN(seconds)
			? Math.max(0, Date.parse(raw) - now())
			: Number.NaN,
	]
	const wait = waits.find((value) => Number.isFinite(value) && value >= 0)

	return wait === undefined
		? undefined
		: Math.min(wait, MAX_RETRY_AFTER_MILLISECONDS)
}

/** The SDKs' connection errors by name, and the platform's own. */
const NETWORK_ERROR_NAMES = new Set([
	'APIConnectionError',
	'APIConnectionTimeoutError',
	'APIUserAbortError',
	'AbortError',
	'TimeoutError',
])

/** Node's and undici's codes for a connection that failed or broke. */
const NETWORK_ERROR_CODE =
	/^(?:E(?:AI_AGAIN|CONNABORTED|CONNREFUSED|CONNRESET|HOSTUNREACH|NETUNREACH|NOTFOUND|PIPE|TIMEDOUT)|UND_ERR_\w+)$/

/** Whether an error without a status is the network's, down its cause chain; anything else is a bug of ours. */
export function isNetworkError(error: unknown): boolean {
	let current: unknown = error

	for (let depth = 0; current && depth < 5; depth += 1) {
		const { cause, code, name } = current as {
			cause?: unknown
			code?: unknown
			name?: unknown
		}

		if (
			(typeof name === 'string' && NETWORK_ERROR_NAMES.has(name)) ||
			(typeof code === 'string' && NETWORK_ERROR_CODE.test(code))
		) {
			return true
		}

		current = cause
	}

	return false
}

/** What an SDK threw, classified the same way for every provider. */
export function providerFailure(provider: string, error: unknown): AiError {
	if (error instanceof AiError) {
		return error
	}

	const status = (
		error as {
			status?: unknown
		}
	)?.status
	const hasStatus = typeof status === 'number'
	const retryable = hasStatus
		? status >= 500 || RETRYABLE_STATUS.has(status)
		: isNetworkError(error)

	return new AiProviderError(
		`${provider}${hasStatus ? ` (${status})` : ''}: ${error instanceof Error ? error.message : String(error)}`,
		retryable,
		{
			cause: error,
			retryAfterMilliseconds: retryable ? retryAfterOf(error) : undefined,
		},
	)
}

/** The provider's SDK is an optional peer, and this app did not install it. */
export function sdkMissing(
	provider: string,
	packageName: string,
	cause: unknown,
): AiConfigError {
	return new AiConfigError(
		`the ${provider} provider needs ${packageName} — install it in the app that registers AiModule`,
		cause,
	)
}

/** The client given, or one created on first use and kept; a failed creation is tried again. */
export function lazyClient<T>(
	given: T | undefined,
	create: () => Promise<T>,
): () => Promise<T> {
	let client: Promise<T> | undefined

	return () => {
		if (given) {
			return Promise.resolve(given)
		}

		client ??= create().catch((error: unknown) => {
			client = undefined
			throw error
		})

		return client
	}
}

/** What every adapter is built with. */
export type ProviderOptions<Client> = {
	apiKey?: string
	/** Replaces the SDK's own client. */
	client?: Client
	model: string
}
