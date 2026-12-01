/** The packaging entry is built earlier than the contract package, allowing direct verification of the versions written to the installation package on each platform. */
export function assertDistributionVersion(value) {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?![\s\S])/u.test(value)
  ) {
    throw new Error(`分发版本必须为 MAJOR.MINOR.PATCH：${value}`);
  }
  return value;
}
