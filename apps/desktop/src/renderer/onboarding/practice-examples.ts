/** Six examples demonstrate oral narration, translation, and instruction in sequence; the specific pattern is determined by actual shortcut keys. The specific text is only available in the three-language catalog. */
export const PRACTICE_EXAMPLES = [
  { id: 'fillers', mode: 'dictation', scene: 'message', app: 'Slack', icon: 'slack' },
  { id: 'correction', mode: 'dictation', scene: 'email', app: 'Gmail', icon: 'gmail' },
  { id: 'structure', mode: 'dictation', scene: 'note', app: 'Apple Notes', icon: 'applenotes' },
  { id: 'translate', mode: 'translation', scene: 'message', app: 'WhatsApp', icon: 'whatsapp' },
  { id: 'rewrite', mode: 'command', scene: 'post', app: 'X (Twitter)', icon: 'x' },
  { id: 'create', mode: 'command', scene: 'email', app: 'Gmail', icon: 'gmail' },
] as const;
export type PracticeExample = (typeof PRACTICE_EXAMPLES)[number];
export type PracticeExampleId = PracticeExample['id'];
export function practiceExample(id: PracticeExampleId | undefined): PracticeExample {
  const example = PRACTICE_EXAMPLES.find((item) => item.id === id);
  if (!example) throw new Error('practice example is required');
  return example;
}
