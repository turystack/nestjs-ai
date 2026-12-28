import { AppError } from '@turystack/exceptions'

/*
 * `code` is `ai.<name>` and `message` a fixed sentence: safe in an API's error
 * body. What a developer needs — the provider's words, the failed paths — is
 * in `detail`, a plain field for the log line. The one exception is
 * `AiConfigError`, whose message is the detail: it stops the boot.
 */

/** Any failure of a call to a model. `retryable` says whether the same request can still succeed. */
export class AiError extends AppError {
	/** What happened, for the log line — never the API body. */
	readonly detail: string
	readonly retryable: boolean
	/** How long the provider asked to wait (`retry-after`), in milliseconds. */
	readonly retryAfterMilliseconds?: number

	constructor(input: {
		cause?: unknown
		code: string
		detail: string
		message: string
		retryable: boolean
		retryAfterMilliseconds?: number
		statusCode: number
	}) {
		super(input.message, input.statusCode, input.code)
		this.detail = input.detail
		this.retryable = input.retryable

		if (input.cause !== undefined) {
			this.cause = input.cause
		}

		if (input.retryAfterMilliseconds !== undefined) {
			this.retryAfterMilliseconds = input.retryAfterMilliseconds
		}
	}
}

/** The options, a role or a schema cannot work: fixed in code or config, never by trying again. */
export class AiConfigError extends AiError {
	static readonly code = 'ai.misconfigured'

	constructor(detail: string, cause?: unknown) {
		super({
			cause,
			code: AiConfigError.code,
			detail,
			message: `[AiModule] ${detail}`,
			retryable: false,
			statusCode: 500,
		})
	}
}

/** The role is turned off (`provider: 'none'`). Ask `aiService.role(name).enabled` first. */
export class AiRoleDisabledError extends AiError {
	static readonly code = 'ai.role_disabled'

	constructor(role: string) {
		super({
			code: AiRoleDisabledError.code,
			detail: `the role "${role}" is off (provider: none)`,
			message: 'This AI feature is turned off.',
			retryable: false,
			statusCode: 503,
		})
	}
}

/** The provider failed: an error status, or the network. */
export class AiProviderError extends AiError {
	static readonly code = 'ai.provider_failed'

	constructor(
		detail: string,
		retryable: boolean,
		options: {
			cause?: unknown
			retryAfterMilliseconds?: number
		} = {},
	) {
		super({
			...options,
			code: AiProviderError.code,
			detail,
			message: 'The AI provider answered with an error.',
			retryable,
			statusCode: 502,
		})
	}
}

/** One attempt passed its `timeoutMilliseconds`. */
export class AiTimeoutError extends AiError {
	static readonly code = 'ai.timeout'

	constructor(detail: string, cause?: unknown) {
		super({
			cause,
			code: AiTimeoutError.code,
			detail,
			message: 'The AI provider did not answer in time.',
			retryable: true,
			statusCode: 504,
		})
	}
}

/** The role's circuit is open after repeated failures: the call was not made. */
export class AiCircuitOpenError extends AiError {
	static readonly code = 'ai.circuit_open'

	constructor(role: string) {
		super({
			code: AiCircuitOpenError.code,
			detail: `the circuit of the role "${role}" is open after repeated failures`,
			message: 'The AI provider is temporarily unavailable.',
			retryable: false,
			statusCode: 503,
		})
	}
}

/** The model declined to answer. The same request is declined the same way. */
export class AiRefusedError extends AiError {
	static readonly code = 'ai.refused'

	constructor(detail: string) {
		super({
			code: AiRefusedError.code,
			detail,
			message: 'The AI provider declined the request.',
			retryable: false,
			statusCode: 422,
		})
	}
}

/** The answer was cut at `maxOutputTokens`. It would be cut at the same place again. */
export class AiOutputTruncatedError extends AiError {
	static readonly code = 'ai.output_truncated'

	constructor(detail: string) {
		super({
			code: AiOutputTruncatedError.code,
			detail,
			message: 'The AI answer was cut before its end.',
			retryable: false,
			statusCode: 502,
		})
	}
}

/** The answer is not JSON, or not what the schema asks for. */
export class AiInvalidOutputError extends AiError {
	static readonly code = 'ai.invalid_output'

	constructor(detail: string) {
		super({
			code: AiInvalidOutputError.code,
			detail,
			message: 'The AI answer was not in the expected format.',
			retryable: true,
			statusCode: 502,
		})
	}
}

/** The role spent its `dailyTokenLimit`: the call was not made. */
export class AiTokenLimitError extends AiError {
	static readonly code = 'ai.token_limit_exceeded'

	constructor(detail: string) {
		super({
			code: AiTokenLimitError.code,
			detail,
			message: 'The daily AI limit was reached.',
			retryable: false,
			statusCode: 503,
		})
	}
}

/** `check` or the reviewer still found problems after the last rewrite. */
export class AiReviewRejectedError extends AiError {
	static readonly code = 'ai.review_rejected'

	/** What was still wrong — for the log line, not the API body. */
	readonly problems: readonly string[]

	constructor(problems: readonly string[]) {
		super({
			code: AiReviewRejectedError.code,
			detail: problems.join(' | '),
			message: 'The AI answer did not pass the review.',
			retryable: false,
			statusCode: 422,
		})
		this.problems = problems
	}
}
