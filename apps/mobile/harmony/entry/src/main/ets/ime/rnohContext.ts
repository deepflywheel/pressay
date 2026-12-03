import type common from '@ohos.app.ability.common';

/**
 * RNOH only accepts a UIAbilityContext, and the IME extension has no UIAbility. Use the extension context as
 * the prototype and add the `abilityInfo` that RNOH reads (the coordinator keys its singleton on its name);
 * all other resources, directories and configuration come from the extension itself.
 */
export function rnohContextOf(
  context: common.Context,
  abilityName: string,
): common.UIAbilityContext {
  const proxy = Object.create(context);
  proxy.abilityInfo = { name: abilityName, bundleName: context.applicationInfo.name };
  return proxy as common.UIAbilityContext;
}

/** RNOH coordinator capabilities used by ImeController (.ts cannot import ArkTS modules, so declared
 * structurally). */
export interface KeyboardRuntime {
  getRNOHCoreContext(): object;
  onWindowSizeChange(size: { width: number; height: number }): void;
}
