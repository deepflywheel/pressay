export function signingInput(name, environment = process.env) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Set ${name} for the selected release signing configuration.`);
  return value;
}

export function macSigningIdentity() {
  return signingInput('DF_PRESSAY_MAC_SIGNING_IDENTITY');
}
