import { getServerEnv } from '../../config/env.js';
import type {
  AdminSpeechProvider,
  SpeechClientCapability,
  SpeechProviderDirectoryItem,
} from '@pressay/contracts';

/**
 * Server-side code support directory: The unique factual source of provider privacy and routing metadata.
 * "Code support" does not equal "openness to users"; the scope of openness is determined by the speech_provider_policies allowlist.
 * The disclosure text must be verified against the provider's current public policies before the provider can be enabled.
 */
export interface SupportedSpeechProvider {
  readonly id: string;
  readonly displayName: string;
  /** The currently deployed model is frozen; the grant issuance and Admin display share this fact. */
  readonly model: string;
  readonly processingRegion: string;
  readonly dataRegion: 'us' | 'eu' | 'apac' | 'cn';
  readonly audioRetention: string;
  readonly trainingUse: string;
  readonly privacyPolicyUrl: string;
  readonly autoEligible: boolean;
  /** Admin displayed connection requirements; the client declares full protocol support using supportedProviderIds. */
  readonly requiredCapabilities: readonly SpeechClientCapability[];
  /** Maximum expiration window of issued short-term credentials in seconds; the confirmation box will display accordingly. */
  readonly maxCredentialTtlSeconds: number;
  /**
   * Is the short-term credential forced to be used once only on the provider side?
   *
   * Determine when to release concurrent quotas per account: For mandatory exchanges, quotas are released immediately; for non-mandatory exchanges, quotas must be held until the credentials expire.
   * (See @deepflywheel/speech). This is a fact about the vendor's capabilities, not our strategy.
   */
  readonly credentialSingleUse: boolean;
}

export const SUPPORTED_SPEECH_PROVIDERS: readonly SupportedSpeechProvider[] = [
  {
    id: 'soniox',
    displayName: 'Soniox',
    model: 'stt-rt-v6',
    processingRegion: '美国',
    dataRegion: 'us',
    audioRetention: '音频用于实时转写，按 Soniox 现行隐私政策处理与保留；Pressay 不存储原始音频。',
    trainingUse: '是否用于模型改进以 Soniox 现行隐私政策为准。',
    privacyPolicyUrl: 'https://soniox.com/policies/privacy-policy',
    autoEligible: true,
    requiredCapabilities: [],
    maxCredentialTtlSeconds: 10 * 60,
    // When issuing, set single_use: true; enforced by Soniox.
    credentialSingleUse: true,
  },
  {
    id: 'bailian',
    displayName: '阿里云百炼',
    model: 'qwen-audio-3.0-asr-flash-streaming',
    processingRegion: '中国北京',
    dataRegion: 'cn',
    audioRetention:
      '音频在中国北京地域用于实时转写，按阿里云现行隐私政策处理与保留；Pressay 不存储原始音频。',
    trainingUse: '是否用于模型改进以阿里云现行隐私政策为准。',
    privacyPolicyUrl: 'https://www.alibabacloud.com/help/faq-detail/42425.htm',
    autoEligible: true,
    // Bailian real-time endpoints authenticate with the Authorization header: Only transport layers that can set the header during the handshake are allowed.
    requiredCapabilities: ['websocket_headers'],
    maxCredentialTtlSeconds: 2 * 60,
    // The Bailian Short-term key only supports `expire_in_seconds`. It cannot be declared as a single issuance; multiple connections can be established within the TTL period.
    credentialSingleUse: false,
  },
];

export function findSupportedSpeechProvider(id: string): SupportedSpeechProvider | null {
  const entry = SUPPORTED_SPEECH_PROVIDERS.find((provider) => provider.id === id);
  return entry ? withConfiguredModel(entry) : null;
}

function withConfiguredModel(entry: SupportedSpeechProvider): SupportedSpeechProvider {
  const slot = getServerEnv().asrSlots.find((slot) => slot.provider === entry.id);
  return slot ? { ...entry, model: slot.model } : entry;
}

export function toDirectoryItem(provider: SupportedSpeechProvider): SpeechProviderDirectoryItem {
  return {
    id: provider.id,
    displayName: provider.displayName,
    processingRegion: provider.processingRegion,
    dataRegion: provider.dataRegion,
    audioRetention: provider.audioRetention,
    trainingUse: provider.trainingUse,
    privacyPolicyUrl: provider.privacyPolicyUrl,
    autoEligible: provider.autoEligible,
  };
}

export function toAdminItem(
  provider: SupportedSpeechProvider,
  enabled: boolean,
  selectedAccounts: number,
): AdminSpeechProvider {
  return {
    ...toDirectoryItem(provider),
    model: withConfiguredModel(provider).model,
    requiredCapabilities: [...provider.requiredCapabilities],
    enabled,
    maxCredentialTtlSeconds: provider.maxCredentialTtlSeconds,
    selectedAccounts,
  };
}
