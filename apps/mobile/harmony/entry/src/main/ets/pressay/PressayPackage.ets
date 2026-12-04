import { RNOHPackage } from '@rnoh/react-native-openharmony';
import { TurboModulesFactory } from '@rnoh/react-native-openharmony/ts';
import type { TurboModule, TurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import { PressayMobileRuntimeModule } from './PressayMobileRuntimeModule';
import { KeyboardHostModule } from '../ime/KeyboardHostModule';
import { ImeModule } from '../ime/ImeModule';
import { PressayRecordingStoreModule } from './PressayRecordingStoreModule';

class PressayTurboModulesFactory extends TurboModulesFactory {
  createTurboModule(name: string): TurboModule | null {
    if (name === PressayMobileRuntimeModule.NAME) return new PressayMobileRuntimeModule(this.ctx);
    if (name === PressayRecordingStoreModule.NAME) return new PressayRecordingStoreModule(this.ctx);
    // The two below are only used by the keyboard RN instance in the input method process.
    if (name === KeyboardHostModule.NAME) return new KeyboardHostModule(this.ctx);
    if (name === ImeModule.NAME) return new ImeModule(this.ctx);
    return null;
  }

  hasTurboModule(name: string): boolean {
    return (
      name === PressayMobileRuntimeModule.NAME ||
      name === PressayRecordingStoreModule.NAME ||
      name === KeyboardHostModule.NAME ||
      name === ImeModule.NAME
    );
  }
}

/** Pressay's own native modules (C++ method tables are in cpp/pressay/PressayPackage.h). */
export class PressayPackage extends RNOHPackage {
  createTurboModulesFactory(ctx: TurboModuleContext): TurboModulesFactory {
    return new PressayTurboModulesFactory(ctx);
  }
}
