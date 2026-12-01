export default function plan(
  { controlCommand, packageCommand, withEnv, withEnvSet, withPublicEnvs },
  { scope = 'all', stream = false } = {},
) {
  const definition = ({ stream = false } = {}) => [
    withEnv('pressay', 'server', packageCommand('.', stream ? 'dev:stream' : 'dev')),
  ];
  return typeof definition === 'function' ? definition({ stream }) : definition;
}
