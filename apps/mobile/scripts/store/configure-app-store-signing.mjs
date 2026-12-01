import { signingInput } from '../../../../scripts/toolchain/scripts/store-release/signing-inputs.mjs';
import { configureAppleSigning } from '../../../../scripts/toolchain/scripts/store-release/apple-signing.mjs';

const targets = [
  {
    identifier: 'com.deepflywheel.pressay',
    bundleName: 'Pressay',
    profileName: signingInput('DF_PRESSAY_IOS_PROFILE_MAIN'),
    capabilities: ['APP_GROUPS', 'ASSOCIATED_DOMAINS'],
    requiredEntitlements: [
      'com.apple.developer.associated-domains',
      'com.apple.security.application-groups',
    ],
  },
  {
    identifier: 'com.deepflywheel.pressay.keyboard',
    bundleName: 'Pressay Keyboard',
    profileName: signingInput('DF_PRESSAY_IOS_PROFILE_KEYBOARD'),
    capabilities: ['APP_GROUPS'],
    requiredEntitlements: ['com.apple.security.application-groups'],
  },
];

await configureAppleSigning(targets);
