import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AiConfigError } from '@/ai.errors.js'
import { aiJsonSchema } from '@/ai.json-schema.js'

describe('aiJsonSchema', () => {
	it('tells a pattern that happens to read like the name of a check', () => {
		expect(
			JSON.stringify(
				aiJsonSchema(
					z.object({
						a: z.string().regex(/includes/),
					}),
				),
			),
		).toContain('(pattern: includes)')
	})

	it('closes every object, requires every field and tells the constraints in words', () => {
		expect(
			aiJsonSchema(
				z.object({
					kind: z.enum([
						'a',
						'b',
					]),
					tags: z.array(z.string()).max(3),
					title: z.string().min(1).max(60).describe('Shown in the search'),
					words: z.number().int(),
				}),
			),
		).toEqual({
			additionalProperties: false,
			properties: {
				kind: {
					enum: [
						'a',
						'b',
					],
					type: 'string',
				},
				tags: {
					description: '(maxItems: 3)',
					items: {
						type: 'string',
					},
					type: 'array',
				},
				title: {
					description: 'Shown in the search (maxLength: 60, minLength: 1)',
					type: 'string',
				},
				words: {
					type: 'integer',
				},
			},
			required: [
				'kind',
				'tags',
				'title',
				'words',
			],
			type: 'object',
		})
	})

	it('writes a discriminated union as anyOf and a literal as an enum of one', () => {
		const schema = aiJsonSchema(
			z.object({
				item: z.discriminatedUnion('kind', [
					z.object({
						kind: z.literal('text'),
					}),
					z.object({
						kind: z.literal('link'),
						url: z.string().nullable(),
					}),
				]),
			}),
		)

		expect(JSON.stringify(schema)).not.toMatch(/oneOf|const/)
		expect(schema).toMatchObject({
			properties: {
				item: {
					anyOf: [
						{
							properties: {
								kind: {
									enum: [
										'text',
									],
									type: 'string',
								},
							},
						},
						{
							properties: {
								url: {
									anyOf: [
										{
											type: 'string',
										},
										{
											type: 'null',
										},
									],
								},
							},
						},
					],
				},
			},
		})
	})

	it('writes in place a schema that carries an id', () => {
		const Named = z
			.object({
				title: z.string(),
			})
			.meta({
				id: 'AiJsonSchemaNamed',
			})
		const schema = aiJsonSchema(
			z.object({
				en: Named,
				'pt-br': Named,
			}),
		)

		expect(JSON.stringify(schema)).not.toMatch(/\$ref|\$defs/)
		expect(schema).toMatchObject({
			properties: {
				en: {
					properties: {
						title: {
							type: 'string',
						},
					},
				},
				'pt-br': {
					type: 'object',
				},
			},
		})
	})

	it('tells every pattern of a string, and the limits of a schema described again', () => {
		const title = z.string().max(60).meta({
			id: 'Title',
		})

		expect(
			aiJsonSchema(
				z.object({
					image: z.string().startsWith('https://').endsWith('.png').max(9),
					title: title.describe('The headline'),
				}),
			).properties,
		).toEqual({
			image: {
				description: expect.stringMatching(
					/^\(maxLength: 9, pattern: .*https.*, pattern: .*png.*\)$/,
				),
				type: 'string',
			},
			title: {
				description: 'The headline (maxLength: 60)',
				type: 'string',
			},
		})
	})

	it('describes what the model writes, not what a transform makes of it', () => {
		expect(
			aiJsonSchema(
				z
					.object({
						count: z.string(),
					})
					.transform(({ count }) => Number(count)),
			),
		).toMatchObject({
			properties: {
				count: {
					type: 'string',
				},
			},
			type: 'object',
		})
	})

	const Tree: z.ZodType = z.object({
		get children() {
			return z.array(Tree)
		},
	})

	it.each([
		[
			'an optional field',
			z.object({
				a: z.object({
					b: z.string().optional(),
				}),
			}),
			/schema\.a\.b may be left out/,
		],
		[
			'a record',
			z.object({
				a: z.record(z.string(), z.string()),
			}),
			/schema\.a takes any key/,
		],
		[
			'a tuple',
			z.object({
				a: z.tuple([
					z.string(),
				]),
			}),
			/schema\.a is a tuple/,
		],
		[
			'an intersection',
			z.object({
				a: z.intersection(z.string(), z.string().max(3)),
			}),
			/schema\.a has no plain type/,
		],
		[
			'any',
			z.object({
				a: z.any(),
			}),
			/schema\.a/,
		],
		[
			'a tree',
			Tree,
			/refers to itself/,
		],
		[
			'a date',
			z.object({
				a: z.date(),
			}),
			/has no JSON Schema/,
		],
		[
			'a list at the root',
			z.array(z.string()),
			/object at its root/,
		],
		[
			'a type list with an enum',
			z.object({
				a: z.any().meta({
					enum: [
						'a',
						null,
					],
					type: [
						'string',
						'null',
					],
				}),
			}),
			/schema\.a has no plain type/,
		],
		[
			'a type list with a type that has contents',
			z.object({
				a: z.any().meta({
					items: {
						type: 'string',
					},
					type: [
						'array',
						'null',
					],
				}),
			}),
			/schema\.a has no plain type/,
		],
	])('refuses %s, saying where', (_, schema, message) => {
		expect(() => aiJsonSchema(schema)).toThrow(AiConfigError)
		expect(() => aiJsonSchema(schema)).toThrow(message)
	})
})
