export function selectIOSSimulatorTarget(
  runtimes,
  { deviceTypeIdentifier, deviceTypeName, preferPro = false } = {},
) {
  const matchers = deviceTypeIdentifier
    ? [(type) => type.identifier === deviceTypeIdentifier]
    : deviceTypeName
      ? [(type) => type.name === deviceTypeName]
      : [
          ...(preferPro ? [(type) => /iPhone .* Pro$/u.test(type.name ?? '')] : []),
          (type) => type.name?.startsWith('iPhone'),
        ];
  const candidates = runtimes
    .filter((candidate) => candidate.isAvailable && candidate.identifier?.includes('.iOS-'))
    .toSorted((left, right) =>
      right.version.localeCompare(left.version, undefined, { numeric: true }),
    );
  for (const matches of matchers) {
    for (const runtime of candidates) {
      const deviceType = (runtime.supportedDeviceTypes ?? []).find(matches);
      if (deviceType) return { runtime, deviceType };
    }
  }
  throw new Error(
    `没有可用的 iOS Simulator runtime 支持 ${deviceTypeIdentifier ?? deviceTypeName ?? 'iPhone'}`,
  );
}
