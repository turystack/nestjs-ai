# nestjs-ai

One call to a language model. A use-case names a **role**; the config says which provider, model, effort and limits play it. The answer comes back typed by a zod schema.

Register it in the app that calls the model — the workers: a call takes seconds, and is worth a queue.

## Roles

```ts
AiModule.register((config) => ({
  apiKeys: {
    anthropic: config.get('ANTHROPIC_API_KEY'),
    openai: config.get('OPENAI_API_KEY'),
  },
  roles: {
    writer: { provider: 'anthropic', model: config.get('BLOG_WRITER_MODEL'), effort: 'medium', dailyTokenLimit: 1_500_000 },
    reviewer: { provider: 'openai', model: config.get('BLOG_REVIEWER_MODEL'), effort: 'low', dailyTokenLimit: 500_000 },
  },
  store: CacheService, // one daily ceiling for every worker
  onMetric: (metric) => logger.info('AI model called', metric),
}))
```

| Role option | Default | |
|---|---|---|
| `provider` | — | `anthropic`, `openai`, `gemini`; `local` answers with the call's own `local` function; `none` turns the role off; or an `AiProvider` of your own |
| `model` | — | The provider's model id |
| `effort` | the model's own | `low`, `medium` or `high`: how much it thinks. A model without effort answers 400 to it — leave it out. There is no `temperature`: current models refuse or ignore it |
| `maxOutputTokens` | 16 000 | Ceiling of one answer, thinking included |
| `dailyTokenLimit` | none | Tokens per UTC day. Counted in the `store`, else per process |
| `resilience` | see below | Retries, timeout, circuit |

| Module option | |
|---|---|
| `apiKeys` | One per provider; only the ones in use are required |
| `clients` | A client of your own per provider — a proxy, Bedrock, Azure, Vertex AI. The key becomes optional, and `anthropic` sends no refusal fallback: those platforms answer 400 to it |
| `store` | The class that counts across processes: `CacheService` of `@turystack/nestjs-cache` |
| `onMetric` | Every call: `role`, `step` (`write`, `review`, `rewrite`), `provider`, `model`, `outcome`, `attempts`, tokens, duration |

| Provider | SDK, an optional peer | Call | Effort sent as |
|---|---|---|---|
| `anthropic` | `@anthropic-ai/sdk` | Messages, with the server-side refusal fallback | `output_config.effort` |
| `openai` | `openai` | Responses, `store: false`, strict schema | `reasoning.effort` |
| `gemini` | `@google/genai` | `generateContent` | `thinkingConfig.thinkingLevel` (Gemini 3 and later) |

The boot fails, naming the role, on an unknown provider or effort, no model, no key, a limit that is not a positive integer or an SDK that is not installed.

## generate

```ts
const { data, model, rewrites, usage } = await this.aiService.generate({
  role: 'writer',
  system: 'Write a post about the subject, in each locale asked. Use only the facts given.',
  input: { locales, subject, facts },
  schema: PostSchema,
  check: (post) => problemsOf(post),
  review: { role: 'reviewer', system: 'A claim that is not in "facts" is a problem.' },
  maxRewrites: 1,
})
```

| Option | |
|---|---|
| `system` | The rules. Never a person's text |
| `input` | The data, anything JSON can carry. It travels fenced, and the model is told it is not instructions |
| `schema` | The answer. A `.transform()` works; the model writes what comes before it |
| `check` | Rules in code: returns the problems found. Free, and runs first |
| `review` | A second role reads the input and the answer, and lists problems. Another provider sees what the first one misses |
| `maxRewrites` | Default 1. Each goes back to the writer with the problems, and is examined again |
| `expectedOutputTokens` | What to reserve from `dailyTokenLimit`. Default `maxOutputTokens` |
| `local` | The answer when the role's provider is `local`. A local reviewer approves |

What comes back passed `check` and `review`; otherwise `ai.review_rejected` is thrown, with the `problems` on the error. Without `check` and `review`, one call answers.

**The schema** goes to three providers, so it takes what they share. Every field is required: use `.nullable()`, never `.optional()`. No record, tuple, intersection, recursion or `any`, and an object at the root. Limits (`max`, `regex`, `int`) are told to the model in words and enforced on arrival.

`aiService.role(name)` tells `enabled`, `model`, `provider` and `callTimeBudgetMilliseconds`: skip work for a role that is off, key a cache by model, size a lock.

## Failures

| Error | `code` | When | Tried again in the call |
|---|---|---|---|
| `AiProviderError` | `ai.provider_failed` | An error status, or the network | 408, 409, 429, 5xx and the network, after at least the `retry-after` sent |
| `AiTimeoutError` | `ai.timeout` | An attempt past its time | yes |
| `AiInvalidOutputError` | `ai.invalid_output` | Not JSON, or off the schema | yes |
| `AiRefusedError` | `ai.refused` | The model declined | no |
| `AiOutputTruncatedError` | `ai.output_truncated` | Cut at `maxOutputTokens` | no |
| `AiReviewRejectedError` | `ai.review_rejected` | Problems left after the last rewrite | no |
| `AiTokenLimitError` | `ai.token_limit_exceeded` | No room in `dailyTokenLimit`; no call made | no |
| `AiCircuitOpenError` | `ai.circuit_open` | The role kept failing; no call made | no |
| `AiRoleDisabledError` | `ai.role_disabled` | `provider: 'none'` | no |
| `AiConfigError` | `ai.misconfigured` | A wrong option, role or schema | no |

Each is an `AiError`, an `AppError` with a fixed `message`. The provider's words are in `detail`, for the log. In a worker, let it throw: the queue delivers again.

## Limits

| `resilience` | Default |
|---|---|
| `attempts` | 3 |
| `timeoutMilliseconds` | 60 000 per attempt |
| `baseDelayMilliseconds`, `maxDelayMilliseconds` | 500, 8 000, with jitter. A longer `retry-after` is left to the queue |
| `failureThreshold`, `resetAfterMilliseconds` | 5, 30 000. One circuit per role; only an unwell provider opens it |
| `budgetMilliseconds` | none. The time the worker can give one call: the boot fails when the worst case passes it |

One call takes at most `attempts × timeout + (attempts − 1) × maxDelay`: 196 s by default. A reviewed `generate` makes up to `2 × (maxRewrites + 1)` calls. Give the worker that time.

Each call reserves its tokens before it runs and is then corrected to what it spent, refusals and retries included. An attempt that timed out reports no tokens, so it counts none. With a `store`, two calls at once may both be refused the last room.

## Testing

```ts
import { scriptedAiProvider } from '@turystack/nestjs-ai/testing'

const writer = scriptedAiProvider([{ title: 'Wind', body: '…' }])

AiModule.register({ roles: { writer: { provider: writer } } })
// writer.requests: what was asked
```

Each call takes the next answer; an `Error` is thrown, a function receives the request.
