import { SPEECH_PROVIDER_SCHEMA } from '@pressay/contracts';
import { z } from 'zod';

const speechPoolPolicy = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  },
  z
    .object({
      minimum: z.number().int().min(1).max(20).default(2),
      maximum: z.number().int().min(1).max(20).default(2),
      minRemainingSeconds: z.number().int().min(1).max(90).default(20),
      backgroundRpm: z.number().int().min(1).max(20).default(2),
    })
    .strict()
    .prefault({})
    .refine((value) => value.maximum >= value.minimum, '共享池 maximum 不得低于 minimum'),
);

const slotSchema = z.object({
  provider: SPEECH_PROVIDER_SCHEMA,
  model: z.string().trim().min(1),
  apiKey: z.string().trim().min(1),
  poolRpm: z.coerce.number().int().min(0).max(10000).default(0),
  poolPolicy: speechPoolPolicy,
});

export function readAsrSlots(input: NodeJS.ProcessEnv) {
  // Existing self-hosted installations can migrate their env atomically on their next restart.
  if (!Object.keys(input).some((name) => name.startsWith('PRESSAY_ASR_'))) {
    const legacy: NodeJS.ProcessEnv = {};
    let index = 0;
    for (const [provider, model] of [
      ['soniox', 'stt-rt-v6'],
      ['bailian', 'qwen-audio-3.0-asr-flash-streaming'],
    ] as const) {
      const old = 'DF_SPEECH_' + provider.toUpperCase() + '_';
      if (!input[old + 'API_KEY']?.trim()) continue;
      const prefix = 'PRESSAY_ASR_' + ++index + '_';
      legacy[prefix + 'PROVIDER'] = provider;
      legacy[prefix + 'MODEL'] = model;
      for (const key of ['API_KEY', 'POOL_RPM', 'POOL_POLICY'])
        legacy[prefix + key] = input[old + key];
    }
    input = legacy;
  }
  const indices = new Set<number>();
  for (const name of Object.keys(input)) {
    if (!name.startsWith('PRESSAY_ASR_')) continue;
    const match = /^PRESSAY_ASR_([1-9]\d*)_(PROVIDER|MODEL|API_KEY|POOL_RPM|POOL_POLICY)$/.exec(
      name,
    );
    if (!match) throw new Error('Invalid numbered ASR configuration field: ' + name);
    indices.add(Number(match[1]));
  }
  const slots: z.infer<typeof slotSchema>[] = [];
  for (let index = 1; index <= indices.size; index++) {
    if (!indices.has(index)) throw new Error('ASR slot numbers must be consecutive from 1');
    const prefix = 'PRESSAY_ASR_' + index + '_';
    const result = slotSchema.safeParse({
      provider: input[prefix + 'PROVIDER'],
      model: input[prefix + 'MODEL'],
      apiKey: input[prefix + 'API_KEY'],
      poolRpm: input[prefix + 'POOL_RPM'],
      poolPolicy: input[prefix + 'POOL_POLICY'],
    });
    if (!result.success)
      throw new Error(
        'Invalid ASR slot ' +
          index +
          ': ' +
          result.error.issues.map((issue) => issue.path.join('.')).join(', '),
      );
    if (slots.some((slot) => slot.provider === result.data.provider))
      throw new Error('Duplicate ASR provider in slot ' + index);
    slots.push(result.data);
  }
  return slots;
}
