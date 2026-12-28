<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/nestjs-ai</h1>
  <p>One call to a language model in NestJS: the provider in the config, the answer typed by a schema.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/nestjs-ai"><img src="https://img.shields.io/npm/v/@turystack/nestjs-ai" alt="npm version" /></a>
    <a href="https://github.com/turystack/nestjs-ai/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/nestjs-ai/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/nestjs-ai/actions/workflows/tests.yml"><img src="https://github.com/turystack/nestjs-ai/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/nestjs-ai/actions/workflows/build.yml"><img src="https://github.com/turystack/nestjs-ai/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/nestjs-ai/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/nestjs-ai/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/nestjs-ai">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/nestjs-ai">npm</a> ·
    <a href="https://github.com/turystack/nestjs-ai/issues">Issues</a>
  </p>
</div>

## What it solves

A use-case asks a **role** for an answer; the config says which provider and model play it.

- **Anthropic, OpenAI and Gemini** behind one call, each SDK an optional peer.
- **Typed answers:** a zod schema is sent as the output format and checked on arrival.
- **Review built in:** `check` runs your rules in code, `review` asks a second role, and what fails is written again.
- **Safe by default:** the input travels as data, apart from the rules.
- **Bounded:** retries, timeout, a circuit and a daily token ceiling per role.
- **Free on a developer's machine:** `local` answers with your own function, `none` turns a role off.

Not here: chat, streaming, tools, images and embeddings.

## Installation

```bash
pnpm add @turystack/nestjs-ai
```

### Peer dependencies

The host application provides these:

```bash
pnpm add @nestjs/common @nestjs/core @turystack/exceptions @turystack/nestjs-config @turystack/nestjs-resilience reflect-metadata zod
```

And the SDK of each provider the roles use: `@anthropic-ai/sdk`, `openai` or `@google/genai`.

## Example

```ts
import { Injectable, Module } from '@nestjs/common'
import { AiModule, AiService } from '@turystack/nestjs-ai'
import { z } from 'zod'

const DescriptionSchema = z.object({
  title: z.string().max(60),
  body: z.string(),
})

@Injectable()
export class DescribeProductUseCase {
  constructor(private readonly aiService: AiService) {}

  async execute(product: { name: string; facts: string[] }) {
    const { data } = await this.aiService.generate({
      role: 'writer',
      system: 'Write a short product description. Use only the facts given.',
      input: product,
      schema: DescriptionSchema,
      review: {
        role: 'reviewer',
        system: 'A claim that is not in "facts" is a problem.',
      },
    })

    return data
  }
}

@Module({
  imports: [
    AiModule.register((config) => ({
      apiKeys: {
        anthropic: config.get('ANTHROPIC_API_KEY'),
        openai: config.get('OPENAI_API_KEY'),
      },
      roles: {
        writer: { provider: 'anthropic', model: config.get('WRITER_MODEL') },
        reviewer: { provider: 'openai', model: config.get('REVIEWER_MODEL') },
      },
    })),
  ],
  providers: [DescribeProductUseCase],
})
export class AppModule {}
```

## Documentation

Options, API reference and examples:

**https://tury.dev/libs/nestjs-ai**

## Development

```bash
pnpm install
pnpm typecheck
pnpm check
pnpm test
pnpm build
```

No test calls a real model.

## License

[MIT](https://github.com/turystack/nestjs-ai/blob/main/LICENSE) © Turystack
