// HarmonyOS has no native RevenueCat implementation and no store channel to integrate: every call fails as
// "unavailable", which failure() in store-purchases-sdk classifies as unavailable. Constants use the SDK's
// same-named keys so evaluating the module never throws.
const unavailable = () =>
  Promise.reject(
    Object.assign(new Error('Purchases unavailable on HarmonyOS'), { code: 'STORE_PROBLEM_ERROR' }),
  );
const Purchases = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === 'configure' || key === 'setLogLevel' || key === 'setLogHandler'
        ? () => undefined
        : unavailable,
  },
);
module.exports = Purchases;
module.exports.default = Purchases;
module.exports.LOG_LEVEL = {
  VERBOSE: 'VERBOSE',
  DEBUG: 'DEBUG',
  INFO: 'INFO',
  WARN: 'WARN',
  ERROR: 'ERROR',
};
module.exports.PRORATION_MODE = {};
module.exports.PURCHASES_ERROR_CODE = new Proxy({}, { get: (_target, key) => String(key) });
module.exports.__esModule = true;
