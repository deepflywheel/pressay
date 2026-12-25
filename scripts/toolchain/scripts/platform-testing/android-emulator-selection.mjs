import path from 'node:path';

/** Parse the AVD ini; all values after the first `=` should be enclosed in quotes to prevent the path or parameter values from being truncated. */
export function parseIni(source) {
  const entries = {};
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    entries[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return entries;
}

function singleValue(label, values) {
  const unique = [...new Set(values.filter(Boolean))];
  if (unique.length !== 1) {
    throw new Error(
      `AVD config.ini 的 ${label} ${unique.length ? `互相冲突：${unique.join(', ')}` : '缺失'}`,
    );
  }
  return unique[0];
}

/** Parse API and ABI from the target AVD config.ini simultaneously, and reject target/image drift. */
export function parseAvdExpectation(source) {
  const config = parseIni(source);
  const image = (config['image.sysdir.1'] ?? '').replaceAll('\\', '/');
  const api = singleValue('API', [
    /(?:^|\/)android-(\d+)(?:\/|$)/u.exec(config.target ?? '')?.[1],
    /(?:^|\/)android-(\d+)(?:\/|$)/u.exec(image)?.[1],
  ]);
  const abi = singleValue('ABI', [
    config['abi.type'],
    /\/(arm64-v8a|armeabi-v7a|x86_64|x86)\/?$/u.exec(image)?.[1],
  ]);
  return { api: Number(api), abi };
}

/** `adb devices` Only accepts emulators that have already entered the device state; physical machines and offline versions are not eligible. */
export function parseConnectedEmulatorSerials(source) {
  return source
    .split(/\r?\n/u)
    .map((line) => /^(emulator-\d+)\s+device$/u.exec(line.trim())?.[1])
    .filter(Boolean);
}

/**
 * Destructive runner binds ADB transport_id, rather than just binding a reusable serial.
 * transport_id belongs to this ADB connection; it will become invalid after the original emulator disappears, and will not point to a device that reuses the port later.
 */
export function parseConnectedEmulatorTransports(source) {
  return source.split(/\r?\n/u).flatMap((rawLine) => {
    const line = rawLine.trim();
    const match = /^(emulator-\d+)\s+device\b.*\btransport_id:(\d+)\b/u.exec(line);
    return match ? [{ serial: match[1], transportId: Number(match[2]) }] : [];
  });
}

/** The protocol line for `adb emu avd name` is correct; the rest must contain exactly one AVD name. */
export function parseAvdConsoleName(source) {
  const names = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && line !== 'OK');
  return names.length === 1 ? names[0] : undefined;
}

/** adb emu routes by serial, not transport_id; -t is ambiguous with multiple emulators. */
export function readAvdConsoleName(target, capture) {
  if (!/^emulator-\d+$/u.test(target.serial))
    throw new Error('AVD console 查询需要 emulator serial');
  return parseAvdConsoleName(capture(['-s', target.serial, 'emu', 'avd', 'name']) ?? '');
}

/** Select serial only based on the exact AVD name reported by the console; multiple instances with the same name prevent ambiguity. */
export function selectTargetEmulator(candidates, targetAvd) {
  const matching = candidates.filter((candidate) => candidate.avdName === targetAvd);
  if (matching.length > 1) {
    throw new Error(
      `检测到多个 ${targetAvd} 实例：${matching.map((item) => item.serial).join(', ')}`,
    );
  }
  return matching[0]?.serial;
}

/** Final identity assertion before destructive operations. */
export function assertTargetEmulatorReady(actual, expected) {
  const mismatches = [];
  if (actual.avdName !== expected.avdName) mismatches.push(`AVD=${actual.avdName || '(unknown)'}`);
  if (actual.api !== expected.api) mismatches.push(`API=${String(actual.api)}`);
  if (actual.abi !== expected.abi) mismatches.push(`ABI=${actual.abi || '(unknown)'}`);
  if (!actual.bootComplete) mismatches.push('boot=incomplete');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(actual.bootId ?? ''))
    mismatches.push('boot-id=invalid');
  if (mismatches.length) {
    throw new Error(
      `拒绝操作 Android emulator ${actual.serial}：${mismatches.join(', ')}；` +
        `期望 AVD=${expected.avdName}, API=${String(expected.api)}, ABI=${expected.abi}, boot=complete`,
    );
  }
}

/**
 * After a long build or testing process, re-binding the same emulator.
 *
 * ADB serial will reuse the connection; only rechecking AVD/API/ABI may still misidentify a newly started instance with the same name as the original device.
 * Linux boot_id changes with each startup, so destructive operations must match both serial and boot_id simultaneously.
 */
export function assertTargetEmulatorUnchanged(actual, expected) {
  assertTargetEmulatorReady(actual, expected);
  if (
    actual.serial !== expected.serial ||
    actual.transportId !== expected.transportId ||
    actual.bootId !== expected.bootId
  ) {
    throw new Error(
      `拒绝操作已更换的 Android emulator：` +
        `实际 serial=${actual.serial}, transport=${String(actual.transportId)}, ` +
        `boot-id=${actual.bootId || '(unknown)'}；` +
        `期望 serial=${expected.serial}, transport=${String(expected.transportId)}, ` +
        `boot-id=${expected.bootId}`,
    );
  }
}

export function avdSearchRoots(environment, userHome) {
  // Use the same priority as the emulator itself. It is not allowed to read the same-named AVD in the default directory when the explicit AVD_HOME file is missing.
  if (environment.ANDROID_AVD_HOME) return [environment.ANDROID_AVD_HOME];
  if (environment.ANDROID_USER_HOME) return [path.join(environment.ANDROID_USER_HOME, 'avd')];
  if (environment.ANDROID_EMULATOR_HOME)
    return [path.join(environment.ANDROID_EMULATOR_HOME, 'avd')];
  return [path.join(userHome, '.android', 'avd')];
}

/** The path of the AVD pointer is relative to `.android`, not relative to `.android/avd`. */
export function avdDirectoryCandidates(avdName, avdRoot, pointerSource) {
  const pointer = pointerSource ? parseIni(pointerSource) : {};
  return [
    ...new Set(
      [
        pointer.path,
        pointer['path.rel'] && path.resolve(path.dirname(avdRoot), pointer['path.rel']),
        path.join(avdRoot, `${avdName}.avd`),
      ].filter(Boolean),
    ),
  ];
}

/**
 * The entire AVD home for the self-started instrumentation AVD is cloned by the runner to the temporary directory; therefore `-wipe-data`
 * Only temporary clones will be cleared, and the developer's AVD will never be reset. `-no-snapshot` It is prohibited to write the current state back to the snapshot.
 */
export function ephemeralAvdLaunchArgs(avdName) {
  if (!avdName) throw new Error('ephemeral Android AVD 需要非空名称');
  return [
    '-avd',
    avdName,
    '-no-snapshot',
    '-wipe-data',
    '-no-window',
    '-no-audio',
    '-no-boot-anim',
    '-gpu',
    'swiftshader_indirect',
  ];
}

/** Each round of instrumentation cloning uses a complete UUID; the configuration source name is not included in the console identity. */
export function ephemeralAvdName(runId, prefix = 'DF_QA') {
  const token = runId.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/u.test(token)) throw new Error('ephemeral Android AVD run id 必须是 UUID');
  if (!/^[A-Za-z0-9_-]+$/u.test(prefix)) throw new Error('AVD name prefix 无效');
  return `${prefix}_${token}`;
}

/** Generate the absolute layout of the temporary AVD clone and the standard pointer content. */
export function ephemeralAvdLayout(avdName, root, api) {
  if (!avdName || !path.isAbsolute(root) || !Number.isInteger(api) || api <= 0) {
    throw new Error('ephemeral Android AVD layout 参数无效');
  }
  const avdHome = path.join(root, 'avd');
  const avdDirectory = path.join(avdHome, `${avdName}.avd`);
  return {
    avdHome,
    avdDirectory,
    configPath: path.join(avdDirectory, 'config.ini'),
    pointerPath: path.join(avdHome, `${avdName}.ini`),
    pointerSource: [
      'avd.ini.encoding=UTF-8',
      `path=${avdDirectory}`,
      `target=android-${String(api)}`,
      '',
    ].join('\n'),
  };
}

/**
 * The emulator treats multiple `*.path` configurations as absolute targets for writable partitions; simply copying config.ini is not sufficient.
 * Isolate these paths. The temporary AVD will fail any explicit path closure, allowing the emulator to create within the clone.
 * Own data, SD card, cache, encryption key, and snapshot storage.
 */
export function validatedEphemeralAvdConfig(source) {
  // Android Studio writes this placeholder even when no disk path was selected.
  // Drop the entire entry before checking paths so a duplicate real path still fails.
  source = source.replace(/^disk\.dataPartition\.path=<temp>\r?$/gmu, '');
  const pathKeys = Object.keys(parseIni(source)).filter((key) =>
    /(?:^|\.)path(?:\.|$)/iu.test(key),
  );
  if (pathKeys.length > 0) {
    throw new Error(`AVD config.ini 含不可安全克隆的 host path：${pathKeys.sort().join(', ')}`);
  }
  return source.endsWith('\n') ? source : `${source}\n`;
}

/**
 * The config of the clone cannot continue to claim the source AvdId/display name, otherwise `adb emu avd name`
 * Still fold two concurrent clones into the same identity.
 */
export function ephemeralAvdConfig(source, cloneName) {
  if (!/^[A-Za-z0-9._-]+$/u.test(cloneName)) {
    throw new Error('ephemeral Android AVD 名称无效');
  }
  const safeSource = validatedEphemeralAvdConfig(source);
  const replacements = new Map([
    ['AvdId', cloneName],
    ['avd.ini.displayname', cloneName],
  ]);
  const seen = new Set();
  const lines = safeSource
    .trimEnd()
    .split(/\r?\n/u)
    .map((line) => {
      const separator = line.indexOf('=');
      const key = separator > 0 ? line.slice(0, separator).trim() : undefined;
      if (!key || !replacements.has(key)) return line;
      if (seen.has(key)) throw new Error(`AVD config.ini 重复声明 ${key}`);
      seen.add(key);
      return `${key}=${replacements.get(key)}`;
    });
  for (const [key, value] of replacements) {
    if (!seen.has(key)) lines.push(`${key}=${value}`);
  }
  return `${lines.join('\n')}\n`;
}
