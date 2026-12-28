import { Inject, Injectable } from '@nestjs/common'
import type { z } from 'zod'

import {
	AI_RUNTIME,
	DEFAULT_MAX_REWRITES,
	LOCAL_MODEL,
} from '@/ai.constants.js'
import {
	AiConfigError,
	AiError,
	AiInvalidOutputError,
	AiOutputTruncatedError,
	AiRefusedError,
	AiReviewRejectedError,
	AiRoleDisabledError,
	AiTokenLimitError,
} from '@/ai.errors.js'
import { aiJsonSchema } from '@/ai.json-schema.js'
import { isPositiveInteger } from '@/ai.numbers.js'
import {
	aiReviewSchema,
	reviewMessage,
	reviewSystem,
	rewriteMessage,
	writeMessage,
	writeSystem,
} from '@/ai.prompt.js'
import { aiCallTimeBudget, withResilience } from '@/ai.resilience.js'
import type { AiRoleRuntime, AiRuntime } from '@/ai.runtime.js'
import type {
	AiGenerateOptions,
	AiGenerateResult,
	AiMetric,
	AiProvider,
	AiRole,
	AiUsage,
} from '@/ai.types.js'

/** Rough tokens of a text — 3 characters each, on the side of spending less than reserved. */
const tokensOf = (text: string) => Math.ceil(text.length / 3)

type Call<Schema extends z.ZodType> = {
	expectedOutputTokens?: number
	local: (() => unknown) | undefined
	role: AiRoleRuntime
	schema: Schema
	step: AiMetric['step']
	system: string
	usage: AiUsage
	user: string
}

type Answer<Schema extends z.ZodType> = {
	/** As the schema outputs it. */
	data: z.output<Schema>
	model: string
	/** As the model wrote it, before any transform. */
	written: unknown
}

/**
 * One call to a language model, by role. The project's config says which
 * provider and model answer for it; the caller never knows.
 *
 * @example
 * const { data } = await this.aiService.generate({
 *   role: 'writer',
 *   system: 'Write a short product description. Use only the facts given.',
 *   input: { name, facts },
 *   schema: z.object({ title: z.string().max(60), body: z.string() }),
 *   review: { role: 'reviewer', system: 'A claim that is not in "facts" is a problem.' },
 * })
 */
@Injectable()
export class AiService {
	constructor(
		@Inject(AI_RUNTIME)
		private readonly _runtime: AiRuntime,
	) {}

	/**
	 * Who answers for a role: whether it is on, its model, how long a call may take.
	 *
	 * @throws {AiConfigError} when `AiModule` registers no such role.
	 */
	role(name: string): AiRole {
		const { answeredBy, resilience } = this._role(name)
		const hasProvider = typeof answeredBy === 'object'

		return {
			callTimeBudgetMilliseconds: aiCallTimeBudget(resilience),
			enabled: answeredBy !== 'none',
			model: hasProvider ? answeredBy.model : answeredBy,
			name,
			provider: hasProvider ? answeredBy.name : answeredBy,
		}
	}

	/**
	 * Writes an answer of `schema` to `input`. With `check` or `review`, the
	 * answer is examined and, when problems are found, written again with them
	 * up to `maxRewrites` times: what comes back passed, or `ai.review_rejected`
	 * is thrown.
	 */
	async generate<Schema extends z.ZodType, Input>(
		options: AiGenerateOptions<Schema, Input>,
	): Promise<AiGenerateResult<Schema>> {
		const {
			expectedOutputTokens,
			input,
			local,
			maxRewrites = DEFAULT_MAX_REWRITES,
			review,
			schema,
			system,
		} = options

		if (!Number.isInteger(maxRewrites) || maxRewrites < 0) {
			throw new AiConfigError('maxRewrites is zero or a positive integer')
		}

		if (!isPositiveInteger(expectedOutputTokens)) {
			throw new AiConfigError('expectedOutputTokens is a positive integer')
		}

		const writer = this._enabledRole(options.role)

		// Before the first token is spent.
		if (review) {
			this._enabledRole(review.role)
		}

		const usage: AiUsage = {
			inputTokens: 0,
			outputTokens: 0,
		}
		const write = (step: 'rewrite' | 'write', user: string) =>
			this._call({
				expectedOutputTokens,
				local: local && (() => local(input)),
				role: writer,
				schema,
				step,
				system: writeSystem(system),
				usage,
				user,
			})

		let answer = await write('write', writeMessage(input))
		let rewrites = 0

		for (;;) {
			const problems = await this._problemsOf(options, answer, usage)

			if (problems.length === 0) {
				return {
					data: answer.data,
					model: answer.model,
					rewrites,
					usage,
				}
			}

			if (rewrites >= maxRewrites) {
				throw new AiReviewRejectedError(problems)
			}

			rewrites += 1
			answer = await write(
				'rewrite',
				rewriteMessage(input, answer.written, problems),
			)
		}
	}

	private async _problemsOf<Schema extends z.ZodType, Input>(
		{ check, input, review }: AiGenerateOptions<Schema, Input>,
		answer: Answer<Schema>,
		usage: AiUsage,
	): Promise<readonly string[]> {
		const found = (await check?.(answer.data)) ?? []

		// What code already refused is not worth a reviewer's tokens.
		if (found.length > 0 || !review) {
			return found
		}

		const { data } = await this._call({
			local: () => ({
				problems: [],
			}),
			role: this._enabledRole(review.role),
			schema: aiReviewSchema,
			step: 'review',
			system: reviewSystem(review.system),
			usage,
			user: reviewMessage(input, answer.written),
		})

		return data.problems
	}

	/** One request to one role: the ceiling, the retries, the answer read and the metric. */
	private async _call<Schema extends z.ZodType>(
		call: Call<Schema>,
	): Promise<Answer<Schema>> {
		const { answeredBy, budget } = call.role
		// Before a local answer too: a schema no provider takes fails there first.
		const format = aiJsonSchema(call.schema)

		if (typeof answeredBy !== 'object') {
			return this._answerLocally(call)
		}

		const expected =
			tokensOf(call.system + call.user + JSON.stringify(format)) +
			(call.expectedOutputTokens ?? call.role.maxOutputTokens)

		const reservation = await budget?.reserve(expected)

		if (budget && !reservation) {
			throw new AiTokenLimitError(
				`role "${call.role.name}": dailyTokenLimit has no room for ~${expected} tokens`,
			)
		}

		const started = Date.now()
		const spent: AiUsage = {
			inputTokens: 0,
			outputTokens: 0,
		}
		let attempts = 0
		let outcome = 'ai.unexpected'

		try {
			const answer = await withResilience(
				call.role.name,
				call.role.circuit,
				call.role.resilience,
				(signal) => {
					attempts += 1

					return this._ask(call, answeredBy, format, spent, signal)
				},
			)

			outcome = 'answered'

			return answer
		} catch (error) {
			if (error instanceof AiError) {
				outcome = error.code
			}

			throw error
		} finally {
			call.usage.inputTokens += spent.inputTokens
			call.usage.outputTokens += spent.outputTokens
			await reservation?.settle(spent.inputTokens + spent.outputTokens)
			this._report({
				attempts,
				durationMilliseconds: Date.now() - started,
				inputTokens: spent.inputTokens,
				model: answeredBy.model,
				outcome,
				outputTokens: spent.outputTokens,
				provider: answeredBy.name,
				role: call.role.name,
				step: call.step,
			})
		}
	}

	private _report(metric: AiMetric): void {
		try {
			this._runtime.onMetric?.(metric)
		} catch {
			// Observability must never cost an answer already paid for.
		}
	}

	private async _ask<Schema extends z.ZodType>(
		{ role, schema, system, user }: Call<Schema>,
		provider: AiProvider,
		format: ReturnType<typeof aiJsonSchema>,
		spent: AiUsage,
		signal: AbortSignal,
	): Promise<Answer<Schema>> {
		const answer = await provider.generate(
			{
				effort: role.effort,
				maxOutputTokens: role.maxOutputTokens,
				schema: format,
				system,
				timeoutMilliseconds: role.resilience.timeoutMilliseconds,
				user,
			},
			signal,
		)

		// Billed whatever it says: a refusal and a cut answer count too.
		spent.inputTokens += answer.usage.inputTokens
		spent.outputTokens += answer.usage.outputTokens

		const detail = `role "${role.name}", ${provider.name}: ${answer.detail ?? 'no detail'}`

		if (answer.finish === 'refused') {
			throw new AiRefusedError(detail)
		}

		if (answer.finish === 'truncated') {
			throw new AiOutputTruncatedError(
				`${detail} — raise maxOutputTokens (${role.maxOutputTokens}) or ask for less`,
			)
		}

		let written: unknown

		try {
			written = JSON.parse(answer.text)
		} catch {
			throw new AiInvalidOutputError(`role "${role.name}": not JSON`)
		}

		return {
			data: await this._read(role, schema, written),
			model: answer.model,
			written,
		}
	}

	private async _answerLocally<Schema extends z.ZodType>({
		local,
		role,
		schema,
	}: Call<Schema>): Promise<Answer<Schema>> {
		if (!local) {
			throw new AiConfigError(
				`role "${role.name}" answers locally: pass local to generate`,
			)
		}

		const written = local()

		return {
			data: await this._read(role, schema, written),
			model: LOCAL_MODEL,
			written,
		}
	}

	private async _read<Schema extends z.ZodType>(
		role: AiRoleRuntime,
		schema: Schema,
		written: unknown,
	): Promise<z.output<Schema>> {
		const parsed = await schema.safeParseAsync(written)

		if (!parsed.success) {
			throw new AiInvalidOutputError(
				`role "${role.name}": ${parsed.error.issues
					.map(
						(issue) => `${issue.path.join('.') || 'answer'}: ${issue.message}`,
					)
					.join('; ')}`,
			)
		}

		return parsed.data
	}

	private _role(name: string): AiRoleRuntime {
		const role = this._runtime.roles.get(name)

		if (!role) {
			throw new AiConfigError(
				`no role "${name}" — AiModule registers ${[
					...this._runtime.roles.keys(),
				].join(', ')}`,
			)
		}

		return role
	}

	private _enabledRole(name: string): AiRoleRuntime {
		const role = this._role(name)

		if (role.answeredBy === 'none') {
			throw new AiRoleDisabledError(name)
		}

		return role
	}
}
