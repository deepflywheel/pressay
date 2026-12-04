import { InputMethodExtensionAbility, inputMethodEngine } from '@kit.IMEKit';
import { Want } from '@kit.AbilityKit';
import { RNInstancesCoordinator, StandardRNOHLogger } from '@rnoh/react-native-openharmony';
import { ImeController } from './ImeController';
import { rnohContextOf } from './rnohContext';
import { PressayStore } from '../pressay/PressayStore';

interface PendingInput {
  keyboard: inputMethodEngine.KeyboardController;
  client: inputMethodEngine.InputClient;
}

/** Pressay HarmonyOS input method (counterpart of Android PressayKeyboardService). */
export default class PressayInputMethod extends InputMethodExtensionAbility {
  private controller: ImeController | null = null;
  private coordinator: RNInstancesCoordinator | null = null;
  private readonly ability = inputMethodEngine.getInputMethodAbility();
  /** inputStart that arrived before the controller existed; handed over once it is created. */
  private pendingInput: PendingInput | null = null;
  private destroyed = false;
  private readonly handleInputStop = (): void => {
    this.pendingInput = null;
    this.controller?.handleInputStop();
  };

  onCreate(_want: Want): void {
    // Subscribe before anything async: the system fires the first inputStart right after binding the IME. If it
    // lands while the data group directory is still being resolved, the InputClient is lost and nothing typed
    // or dictated reaches the editor until the user focuses another field.
    this.ability.on('inputStart', (keyboard, client) => {
      if (this.controller) this.controller.onInputStart(keyboard, client);
      else this.pendingInput = { keyboard, client };
    });
    this.ability.on('inputStop', this.handleInputStop);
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
        // Destroyed while the data group was resolving: building a controller now would register listeners
        // and a panel nothing ever tears down.
        if (this.destroyed) return;
        const controller = new ImeController(this.context, store, this.coordinator);
        this.controller = controller;
        const pending = this.pendingInput;
        this.pendingInput = null;
        if (pending) controller.onInputStart(pending.keyboard, pending.client);
        return controller.create();
      })
      .catch((error: Error) => console.error(`[PressayIME] panel create failed: ${error.message}`));
  }

  onDestroy(): void {
    this.destroyed = true;
    this.ability.off('inputStart');
    this.ability.off('inputStop', this.handleInputStop);
    this.pendingInput = null;
    this.controller?.destroy();
    this.controller = null;
    this.coordinator?.onDestroy();
    this.coordinator = null;
  }
}
