// Sops environment loader startup decisions: which Private ENVs the command uses, and by whom it is initiated. Only make decisions, do not touch encrypted data; execution is performed in sops-env.mjs.

/**
 * Convert the parameters into a single command for the platform shell: sh for POSIX, cmd for Windows.
 * In cmd, single quotes are ordinary characters, which can cause the `'pnpm'` to become an unfindable program name. Therefore, different platforms should use different sets of quotes.
 */
export function shellCommand(parts, platform = process.platform) {
  if (platform === 'win32') {
    return parts
      .map((part) => (/[\s"&|<>^()]/u.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part))
      .join(' ');
  }
  return parts.map((part) => `'${part.replaceAll("'", "'\"'\"'")}'`).join(' ');
}

/**
 * Inject `privateFiles` in sequence (with the personal AWS ciphertext first) and then run `command`.
 *
 * POSIX is nested layer by layer `sops exec-env`, and plaintext only exists in sops processes.
 * On Windows, sops commands via `cmd.exe /C`, while Go converts inner quotes to `\"` according to MSVCRT rules; cmd does not recognize it.
 * The nested second layer is broken, reporting `missing file to decrypt`. Therefore, Windows does not pass the command to sops.
 * The caller decodes the ciphertext in `decrypt` one by one into memory, merges it into the sub-process environment, and then executes the command again via cmd.
 * Plain text is only passed to the child process's environment variables, not displayed or saved to disk (the developer credential rules "AWS Dev Personal Credentials").
 * Windows systems cannot be found through commands like `cmd:pnpm` or `astro` using the `.cmd` script format; they cannot be accessed through the shell.
 */
export function launchPlan({ privateFiles, command, platform = process.platform }) {
  if (platform === 'win32') {
    return {
      decrypt: [...privateFiles],
      program: shellCommand(command, platform),
      args: [],
      shell: true,
    };
  }
  if (privateFiles.length === 0) {
    return { decrypt: [], program: command[0], args: command.slice(1), shell: false };
  }
  const nested = privateFiles
    .slice(1)
    .reduceRight(
      (inner, file) => shellCommand(['sops', 'exec-env', file, inner], platform),
      shellCommand(command, platform),
    );
  return {
    decrypt: [],
    program: 'sops',
    args: ['exec-env', privateFiles[0], nested],
    shell: false,
  };
}
