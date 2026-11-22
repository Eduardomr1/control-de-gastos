import { TurboModuleRegistry } from 'react-native';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - internal modules from expo-modules-core
import NativeModulesProxy from 'expo-modules-core/src/NativeModulesProxy';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - internal modules from expo-modules-core
import { createTurboModuleToExpoProxy } from 'expo-modules-core/src/TurboModuleToExpoModuleProxy';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - internal modules from expo-modules-core
import { ensureNativeModulesAreInstalled } from 'expo-modules-core/src/ensureNativeModulesAreInstalled';

type ExpoGlobal = {
  expo?: {
    modules?: Record<string, unknown>;
  };
};

export function requireOptionalNativeModule<ModuleType = unknown>(
  moduleName: string,
): ModuleType | null {
  ensureNativeModulesAreInstalled();

  try {
    const g = globalThis as unknown as ExpoGlobal;
    const proxyMap = NativeModulesProxy as Record<string, unknown>;
    return (
      ((g.expo?.modules?.[moduleName] ??
        proxyMap[moduleName] ??
        createTurboModuleToExpoProxy(TurboModuleRegistry.get(moduleName), moduleName) ??
        null) as ModuleType | null)
    );
  } catch (e) {
    const error = e as Error;
    console.warn(`An error occurred while requiring the '${moduleName}' module: ${error.message}`);
    return null;
  }
}

function createSafeFallbackModule(_moduleName: string): unknown {
  const base: Record<string, unknown> = {
    __isFallback: true,
    isSupported: false,
    Orientation: { portrait: 'portrait', landscape: 'landscape' },
    getRegistrationInfoAsync: async () => null,
    addListener: () => ({ remove: () => undefined }),
    removeListeners: () => undefined,
  };

  return new Proxy(base, {
    get(target, prop: string | symbol) {
      if (prop in target) {
        return target[prop as string];
      }
      if (prop === 'then') {
        return undefined;
      }
      return async () => {
        return { granted: false, canAskAgain: false, canceled: true, assets: [] };
      };
    },
  });
}

export function requireNativeModule<ModuleType = unknown>(moduleName: string): ModuleType {
  const nativeModule = requireOptionalNativeModule<ModuleType>(moduleName);
  if (nativeModule) {
    return nativeModule;
  }
  if (moduleName === 'ExpoGo') {
    throw new Error("Cannot find native module 'ExpoGo'");
  }
  return createSafeFallbackModule(moduleName) as ModuleType;
}
