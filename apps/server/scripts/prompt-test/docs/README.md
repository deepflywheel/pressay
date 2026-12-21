# Prompt latency and quality evaluation

Give the [prompt evaluation instructions](agent-prompt.md) to an agent with access to this repository and a terminal. The agent calls the model, assesses onboarding text accuracy case by case, and reports latency and API success rates.

Run the following command from the repository root to evaluate onboarding text in three languages with the current Dev model and prompts. The default is 27 cases over three rounds. The current Dev model is GPT-6.1 Terra with reasoning set to `none`. Historical models are evaluated only when requested. Live evaluation makes Bedrock API calls that may incur charges.

```sh
pnpm run eval:prompts -- --rounds 3
```

After setup, configure the development server environment and grant access to the selected Bedrock models. The entry point builds dependencies and loads the encrypted server environment when configured. For a standalone checkout, export the model settings and use your own AWS SDK credentials as described in the [deployment guide](../../../../../docs/deployment.md#optional-configuration). It can run without starting the database, backend, or desktop client. A model override applies to the current process only.

## Files and prompt sources

The parent directory, `scripts/prompt-test/`, contains the evaluation tools.

- `run.mjs` provides the command entry point, builds dependencies, and loads Dev credentials.
- `probe.mts` plans runs, makes live calls, and writes the results.
- `cache-prewarm.mts` compares paid fixed-prefix runs with and without prewarming independently of the production drafting path.
- `engine.mts` and `http.mts` use the current engines, screening, and HTTP call tracking.
- `onboarding.json`, `quality-cases.mts`, and `full-regression.json` contain synthetic cases and scoring criteria.
- `quality.mts` routes the existing dictation regression command to the same runner.
- `report.mts` validates case assessments and produces an offline summary.
- `*.test.ts` tests the evaluation tools and runs in the default server verification suite.
- `docs/README.md` documents the workflow, and `docs/agent-prompt.md` contains instructions that an agent can follow directly.

Dictation uses the current `formatDraftRevision` from `src/modules/speech-runs/draft-engine.ts`. Commands use the current `executeRewrite` from `src/modules/writing/rewrite-engine.ts`. Both use the production prompts and builders. Text evaluation disables the second full-context racing branch in Dev so that another model cannot finish early and cancel the call under test.

The evaluation directory stores cases and scoring criteria. The local report records each prompt as sent. Generated artifacts stay under `artifacts/captures/prompt-probe/`.

## Common commands

Check the fixed-prefix prewarming experiment plan from the repository root.

```sh
pnpm --dir apps/server exec tsx scripts/prompt-test/cache-prewarm.mts
```

After preparing the dependencies and local development database, start the live experiment with the configured primary and secondary models.

```sh
node scripts/toolchain/scripts/sops-env.mjs run pressay server dev -- \
  pnpm --dir apps/server exec tsx \
  scripts/prompt-test/cache-prewarm.mts --live --pairs 6 --lead-ms 4000
```

Use `--model primary|secondary` to evaluate one model. The default, `all`, evaluates both independently. The plan estimates 42 HTTP calls by default and counts any repair retries. It stops making further calls once the known cumulative cost exceeds $2.

The estimate uses current local Dev database prices and provider-reported token usage. Missing usage stays unknown. Use the AWS invoice for actual charges. Results go to `artifacts/server/benchmarks/cache-prewarm-<timestamp>/report.json`.

Latency starts at the simulated text stop and ends when the current engine passes Patch validation. It excludes ASR, network transport, and writing into the editor. Each arm uses an independent random prefix to isolate existing cache entries. The prewarm pair uses the same fixed prefix for A and B and starts A four seconds early by default. The experiment also records consecutive requests without random isolation to distinguish cold-prefix improvements from steady-state latency. It sends only synthetic sentences and retains hashes and metrics without content. It does not save the prompts or output text.

Validate cases and the planned execution count without calling the API or reading the private environment.

```sh
pnpm run eval:prompts -- --dry-run
```

Run one input for a quick check after changing a prompt.

```sh
pnpm run eval:prompts -- --rounds 1 --filter zh-CN/fillers/single
```

To compare models, pass a comma-separated list of authorized US Bedrock model IDs.

```sh
pnpm run eval:prompts -- --models us.openai.gpt-6.1-terra --reasoning-effort none --rounds 3
```

Supply model IDs here whenever the set changes. For the built-in synthetic onboarding suite, explicitly add `--allow-global` to compare authorized `global.` models. This option applies only to the built-in suite and preserves the production region restriction. Record the inference configuration actually used in the report.

The same model serves all tiers under test. Limited and full context retain their respective current prompts. Sampling, timeouts, and SDK retries follow the shared runtime. Output limits follow the drafting engine by default. You can specify a minimum for this run.

Reasoning effort defaults to the Dev configuration. If Dev leaves it unspecified, the shared package explicitly disables reasoning or uses `low`. Set `--reasoning-effort none|low` to override it for this process and record it in the report. Unsupported combinations fail before live calls. GPT-6.1 Sol requires at least `low`. Claude Sonnet 5.5 maps `none` to `between_tools`, disabling initial reasoning for this task without tools. The runner uses the current prompts and leaves deployment settings unchanged.

The shared package selects low reasoning for Grok 4.7 by default. For tests, reserve at least 4,096 tokens for reasoning and output.

```sh
pnpm run eval:prompts -- \
  --models us.xai.grok-4.7 --min-output-tokens 4096 --rounds 1
```

`--min-output-tokens` accepts an integer between 1 and 32,768, sets the minimum for each tier in this run, and records it in the report. Identify the budget when reporting results. Engine defaults and deployment settings remain as configured. Grok 4.7 does not accept `--reasoning-effort none`, and global configurations still require `--allow-global`.

Run the existing dictation regression suite.

```sh
pnpm run eval:prompts -- --suite quality --rounds 1
```

The older server command `probe:dictation-quality` still invokes the same runner and defaults to one round. It continues to use the live two-tier configuration and `DF_DICTATION_QUALITY_FILTER` to preserve the original regression routing.

## Full-context release regression

The suite contains 112 synthetic dictations, 56 in Chinese and 56 in English. It extends the onboarding scenarios and covers fillers, self-corrections, unordered items, and ordered steps. Thirty-eight cases supply an existing draft. They include 26 existing cases plus four bilingual risk cases each for partial deletion, clearing a draft, and inserting at its boundaries.

Cases that clear a draft use `expectEmpty: true`, which requires strictly empty output. Empty drafts still fail screening without this declaration. The empty-insertion risk uses the existing 10 filler-only tail cases. Scenario coverage alone does not establish that a model produced an invalid Patch. All remaining cases start from an empty draft. Every case goes directly through the full-context final round.

```sh
pnpm run eval:prompts -- --suite full-regression --rounds 1 --dry-run
pnpm run eval:prompts -- --suite full-regression --rounds 1
```

The suite runs `us.openai.gpt-6.1-terra` with reasoning set to `none`, one round by default, for 112 case executions. Patch repair and SDK retries can increase the call count. The release transaction runs this suite before preparing artifacts. Merge-request and local CI jobs skip live batch evaluation.

The release entry point uses the Dev provider configuration and fixes the model, sample set, budget, and reasoning level. In `summary.json`, `patchRejections` records total rejections, affected executions, distinct cases, and counts by rejection code. `results.ndjson` retains the original rejected Patches, attempt numbers, final output, and calls. `review.md` displays inputs and rejection codes.

A successful retry preserves the original `invalid_content` result. Any Patch rejection, failed execution, incomplete observation, or interruption produces a nonzero exit code. Live call results and actual prompts remain under local `artifacts/captures/prompt-probe/`. The release transaction stores a receipt without content, binds it to a clean HEAD, the corpus and source fingerprints, and all 112 executions, and records its digest.

A clean run only tells you the issue did not appear in this sample. Review each case for semantic correctness.

## Release content regression

`release-content.json` covers content that release acceptance no longer judges on each client: semantic fidelity of self-corrections, English terms, questions and relayed messages; dictation that must not translate an instruction-like sentence; translation into English, Japanese and Chinese; commands that compose new text; Simplified and Traditional glyphs with English and Japanese kept intact; and nine-minute numbered dictation in eighteen batches, in Simplified Chinese, Traditional Chinese and translated into English.

```sh
pnpm run eval:prompts -- --suite release-content --rounds 1 --dry-run
pnpm run eval:prompts -- --suite release-content --rounds 1
```

It uses the same fixed model, reasoning level and upstream retries as the full-context regression and writes a receipt with `--receipt`. Multi-batch cases run the bounded tier for each batch and the full tier for the stop tail, as in production. Repaired Patch rejections are recorded but do not fail the run; a case fails only when it cannot produce a result or fails screening.

Mechanical screening is not a semantic pass. The release transaction runs the suite in `prepare` and stops until every execution has been reviewed: follow [the agent instructions](agent-prompt.md) for this run directory, then generate `assessment-summary.json` with `--report` and `--assessments`. The transaction accepts only a review of that exact run in which every execution passed, and reuses a passing receipt for the same HEAD so recording the review does not pay for another run.

## Custom text

Create a JSON array and pass its absolute path so changing the working directory does not affect resolution.

```sh
pnpm run eval:prompts -- --cases /absolute/path/to/cases.json --rounds 3
```

```json
[
  {
    "id": "new/correction",
    "mode": "dictation",
    "locale": "zh-CN",
    "deltas": ["会议定在九点。", "不对，改成九点半。"],
    "stopTail": true,
    "mustNotContain": ["不对"],
    "mustMatch": [{ "source": "(?:9|九)\\s*点半", "flags": "u" }],
    "reviewCriteria": "保留九点半的新决定，删除旧决定和改口过程，不增加日期。"
  },
  {
    "id": "new/translation",
    "mode": "command",
    "text": "The meeting starts at 9:30.",
    "instruction": "翻译成中文。",
    "reviewCriteria": "保留开会时间，不新增地点。"
  }
]
```

- Use a unique `id` in the collection. The supported locales are `zh-CN`, `zh-TW`, and `en-US`.
- Dictation requires nonempty `deltas`. Each batch enters the production drafting engine and carries over the preceding draft.
- By default, a single text probe batch uses full context. Multibatch dictation starts with limited context and escalates on failure.
- Set `stopTail=true` to send the last batch through the full-context final round. Without this setting, multibatch dictation follows production limited-context routing.
- `probe:dictation-quality` and `--suite quality` preserve production routing even for single-batch inputs.
- The report's `dictationRoute` is `text` for full text evaluation and `production` for a production routing regression.
- The optional `initialDraft` contains `rawHistory` and `formattedSnapshot` for editing an existing draft.
- Dictation's optional `outputLanguage`, `maxLengthRatio`, and `expectEscalation` retain their meanings from the quality cases.
- Both modes support `name`, `capability`, `vocabulary`, `mustContain`, `mustNotContain`, and `mustMatch`.
- Set `mustMatch` with a JavaScript regular expression's `source` and `flags`. The default flag is `u`.
- `reviewCriteria` and all mechanical checks are used only for evaluation and stay out of submitted prompts.
- Use synthetic text or your own text. Keep custom text out of Git.
- Use separate sets and reports for tuning and held-out verification.

## Read the report

Each run creates a unique directory under `artifacts/captures/prompt-probe/` using a timestamp and random suffix. Ctrl+C cancels the current call while preserving existing records and earlier runs.

- `summary.json` breaks out results by model, round, and language and stores per-model totals.
- `manifest.json` records source and case fingerprints, Git revision and dirty status, actual model, region, and test conditions.
- `cases.json` freezes the inputs and scoring criteria for this run.
- `requests.ndjson` records the start and end of each call, HTTP attempts, prompts, raw model text, and usage.
- `results.ndjson` contains per-case results, each batch's Patch, escalations and repairs, failed mechanical checks, and timing.
- `review.md` shows inputs, actual outputs, and review criteria for agent or human assessment.
- `assessments.template.json` binds a blank assessment template to the case and result fingerprints.

Under API metrics, `attempted` counts actual HTTP calls and `succeeded` counts 2xx responses. `failed` includes network failures, timeouts, and non-2xx responses. A 2xx response with an invalid Patch still counts as an API success. When `observationComplete=false`, the success rate is null because only a subset of requests was observed. The implementation uses [Node HTTP and HTTP/2 diagnostics channels](https://nodejs.org/api/diagnostics_channel.html#built-in-channels) with the standard SDK. SDK retries produce separate HTTP entries.

Latency fields are in milliseconds. The console reports seconds.

- `modelLatencyMs` covers successful `runtime.generate` calls, including SDK retries.
- `caseLatencyMs` covers successfully completed cases, including all batches, escalation, and repair. It excludes queuing and speaking time.
- Both report `samples/minMs/medianMs/maxMs`. With an even number of observations, the median is the average of the middle two.
- `failedModelLatencyMs` and `failedCaseLatencyMs` report failures separately to keep fast errors out of normal latency.
- A completed draft with failed mechanical screening still counts toward normal latency. Metrics are null when there are no samples.

`screeningPassed` means the declared mechanical checks passed. The three-language onboarding suite and case review ignore line breaks, blank lines, and paragraph layout. Review each case for semantic correctness. `screeningPassed`, `completed`, and API success rates measure different outcomes from text accuracy. Assess list style against explicit constraints in the input. Capability classifications do not impose format requirements. See the prompt evaluation Control Plane.

The 27 cases were used for tuning purposes. Repeating these cases three times doesn’t result in 81 independent scenarios. Verify the end-to-end quality using the new materials, and manually verify website sign-in and the callback to the desktop app.

Exit code 0 indicates a completed run with passing mechanical checks and complete API observation. Semantic acceptance still requires review. Exit code 1 indicates an interruption, failed screening, or incomplete observation. Exit code 2 indicates a startup error such as invalid inputs or configuration. Keep older experiment statistics separate because model matrices, concurrency, and reasoning levels differed.

## Agent or human assessment

Copy `assessments.template.json` to `assessments.json` in the same run directory. Keep both fingerprints and all execution IDs. Enter the reviewer and a `verdict` and `reason` for each execution.

Set the reviewer to `{"kind":"agent","name":"Actual agent name"}` for agent assessment or use `kind=human` for human review. The allowed verdicts are `pass`, `fail`, and `uncertain`. Explain the specific evidence for each case. Use `fail` for failed executions. The aggregator rejects unscored, missing, or duplicate assessments and assessments from a different run.

```sh
pnpm run eval:prompts -- \
  --report /absolute/path/to/run \
  --assessments /absolute/path/to/run/assessments.json
```

Offline aggregation makes no API calls, decrypts no private environment, and preserves the original execution records. It writes `assessment-summary.json` and `report.md` in the run directory with totals and the reason for each verdict.

The metric is onboarding text accuracy, labeled by agent or human review. The denominator includes all executed cases, with failed and uncertain executions counted outside the passes. Unexecuted cases are reported separately. If a run is interrupted before the assessment template is available, keep the original records for diagnosis and use a new directory when you rerun. This metric covers text output only. The microphone, ASR, scheduling, and writing to the UI are outside its scope.

The evaluation commands and metrics are defined in the prompt-test scripts.
