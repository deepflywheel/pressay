import { InputMethodExtensionAbility } from '@kit.IMEKit';
import { Want } from '@kit.AbilityKit';
import { RNInstancesCoordinator, StandardRNOHLogger } from '@rnoh/react-native-openharmony';
import { ImeController } from './ImeController';
import { rnohContextOf } from './rnohContext';
import { PressayStore } from '../pressay/PressayStore';

/** Pressay HarmonyOS input method (counterpart of Android PressayKeyboardService). */
export default class PressayInputMethod extends InputMethodExtensionAbility {
  private controller: ImeController | null = null;
  private coordinator: RNInstancesCoordinator | null = null;

  onCreate(_want: Want): void {
    try {
      this.coordinator = RNInstancesCoordinator.create({
        logger: new StandardRNOHLogger(),
        uiAbilityContext: rnohContextOf(this.context, 'PressayInputMethod'),
        defaultBackPressHandler: () => {},
      }, { disableCleaningRNInstances: true });
    } catch (error) {
      console.error(`[PressayIME] RNOH init failed: ${(error as Error)?.message ?? error}`);
    }
    // Storage lives in the data group shared by the main app and the IME (see PressayStore.PRESSAY_DATA_GROUP):
    // resolve the group directory before creating the panel.
    PressayStore.open(this.context)
      .then(store => {
        this.controller = new ImeController(this.context, store, this.coordinator);
        return this.controller.create();
      })
      .catch((error: Error) => console.error(`[PressayIME] panel create failed: ${error.message}`));
  }

  onDestroy(): void {
    this.controller?.destroy();
    this.controller = null;
    this.coordinator?.onDestroy();
    this.coordinator = null;
  }
}
