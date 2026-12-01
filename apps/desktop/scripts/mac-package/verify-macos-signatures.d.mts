export type VerificationCommand = (
  command: string,
  args: string[],
) => {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
  error?: Error;
};

export function verifyMacosSignatures(options: {
  appPath: string;
  dmgPath: string;
  run?: VerificationCommand;
  teamId?: string;
}): Array<{ label: string; output: string }>;
