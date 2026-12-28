import { z } from 'zod'

import { AiConfigError } from '@/ai.errors.js'
import type { AiJsonSchema } from '@/ai.types.js'

type Node = Record<string, unknown>

/** Rules not every provider accepts: told in the description, enforced by zod on arrival. */
const CONSTRAINTS = [
	'exclusiveMaximum',
	'exclusiveMinimum',
	'format',
	'maximum',
	'maxItems',
	'maxLength',
	'minimum',
	'minItems',
	'minLength',
	'multipleOf',
	'pattern',
] as const

/** Names zod gives its own string checks; the `pattern` beside them says the rule. */
const CHECK_FORMATS: readonly unknown[] = [
	'ends_with',
	'includes',
	'starts_with',
]

const PLAIN_TYPES: readonly unknown[] = [
	'boolean',
	'integer',
	'null',
	'number',
	'string',
]

const DEFINITION = '#/$defs/'

/**
 * The JSON Schema of a zod schema, in the subset Anthropic, OpenAI (strict)
 * and Gemini all accept: closed objects with every field required, `anyOf`,
 * `enum`, no references. What none of them could honour — an optional field,
 * a record, a tuple, an intersection, `any` — is refused here, by path,
 * instead of by the provider.
 */
export function aiJsonSchema(schema: z.ZodType): AiJsonSchema {
	let source: Node

	try {
		// `input`: what the model writes, before a transform.
		source = z.toJSONSchema(schema, {
			io: 'input',
		}) as Node
	} catch (error) {
		throw new AiConfigError(
			`the schema has no JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
			error,
		)
	}

	const definitions = (source.$defs ?? {}) as Record<string, Node>
	const root = convert(source, 'schema', definitions, [])

	if (root.type !== 'object') {
		throw new AiConfigError('the schema must be an object at its root')
	}

	return root
}

function convert(
	source: Node,
	path: string,
	definitions: Record<string, Node>,
	open: readonly string[],
): Node {
	const reference = source.$ref

	if (typeof reference === 'string') {
		const name = reference.startsWith(DEFINITION)
			? reference.slice(DEFINITION.length)
			: undefined
		const target = name === undefined ? undefined : definitions[name]

		if (name === undefined || !target || open.includes(name)) {
			throw new AiConfigError(
				`${path} refers to itself — return a flat list whose items name their parent`,
			)
		}

		const { $ref: _, ...own } = source

		return convert(
			{
				...target,
				...own,
			},
			path,
			definitions,
			[
				...open,
				name,
			],
		)
	}

	const branches = (source.anyOf ?? source.oneOf) as Node[] | undefined

	if (branches) {
		return described(
			{
				anyOf: branches.map((branch, index) =>
					convert(branch, `${path}|${index}`, definitions, open),
				),
			},
			source,
		)
	}

	// A union of plain types, such as a nullable string.
	if (isPlainUnion(source)) {
		return described(
			{
				anyOf: source.type.map((type) => ({
					type,
				})),
			},
			source,
		)
	}

	if (source.const !== undefined) {
		return described(
			{
				enum: [
					source.const,
				],
				...(source.type !== undefined && {
					type: source.type,
				}),
			},
			source,
		)
	}

	switch (source.type) {
		case 'object':
			return described(objectOf(source, path, definitions, open), source)
		case 'array': {
			if (source.prefixItems || !source.items) {
				throw new AiConfigError(
					`${path} is a tuple — use an object with one field per position`,
				)
			}

			return described(
				{
					items: convert(source.items as Node, `${path}[]`, definitions, open),
					type: 'array',
				},
				source,
			)
		}
		case 'boolean':
		case 'integer':
		case 'null':
		case 'number':
		case 'string':
			return described(
				{
					...(source.enum !== undefined && {
						enum: source.enum,
					}),
					type: source.type,
				},
				source,
			)
		default:
			throw new AiConfigError(
				`${path} has no plain type (an intersection, any, never or a mixed enum) — name what it holds`,
			)
	}
}

/** A `type` list that says it all: with an `enum`, or a type that has contents, it does not. */
function isPlainUnion(source: Node): source is Node & {
	type: string[]
} {
	return (
		Array.isArray(source.type) &&
		source.enum === undefined &&
		source.type.every((type) => PLAIN_TYPES.includes(type))
	)
}

function objectOf(
	source: Node,
	path: string,
	definitions: Record<string, Node>,
	open: readonly string[],
): Node {
	if (source.additionalProperties || source.propertyNames) {
		throw new AiConfigError(
			`${path} takes any key — list its keys, or use an array of { key, value }`,
		)
	}

	const properties = (source.properties ?? {}) as Record<string, Node>
	const names = Object.keys(properties)
	const required = new Set((source.required ?? []) as string[])
	const optional = names.filter((name) => !required.has(name))

	if (optional.length > 0) {
		throw new AiConfigError(
			`${optional.map((name) => `${path}.${name}`).join(', ')} may be left out — use .nullable(), every field must be required`,
		)
	}

	return {
		additionalProperties: false,
		properties: Object.fromEntries(
			names.map((name) => [
				name,
				convert(properties[name] as Node, `${path}.${name}`, definitions, open),
			]),
		),
		required: names,
		type: 'object',
	}
}

/** `node`, with the source's description and the constraints its keywords lost. */
function described(node: Node, source: Node): Node {
	// Two patterns on one string arrive in `allOf`.
	const constraints = [
		source,
		...((source.allOf ?? []) as Node[]),
	].flatMap((rules) =>
		CONSTRAINTS.filter(
			(name) =>
				rules[name] !== undefined &&
				!(name === 'format' && CHECK_FORMATS.includes(rules[name])) &&
				// zod bounds every integer by what JavaScript can hold.
				Math.abs(Number(rules[name])) !== Number.MAX_SAFE_INTEGER,
		).map((name) => `${name}: ${rules[name]}`),
	)
	const description = [
		source.description,
		constraints.length > 0 ? `(${constraints.join(', ')})` : undefined,
	]
		.filter(Boolean)
		.join(' ')

	return {
		...node,
		...(description && {
			description,
		}),
	}
}
