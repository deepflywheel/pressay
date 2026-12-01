import { mobilePolicy } from '../services/api-client';
import { mobileRuntime } from '../native/mobile-runtime';
import { showToast } from './Toast';

export async function checkForMobileUpdate(): Promise<void> {
  try {
    const policy = await mobilePolicy.check('manual');
    if (!policy) showToast('请稍后重试');
    else if (policy.status === 'supported') showToast('mobile.update.latest');
    else await mobileRuntime.openUrl(policy.downloadUrl);
  } catch {
    showToast('请稍后重试');
  }
}
