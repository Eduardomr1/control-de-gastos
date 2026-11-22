// Configuración de Metro con shims de compatibilidad cuando el binario nativo
// en el dispositivo no incluye worklets/reanimated, RNSVG o módulos nativos nuevos.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const SHIM_MAP = {
  'react-native-reanimated': path.resolve(__dirname, 'src/shared/lib/reanimatedShim.ts'),
  'react-native-svg': path.resolve(__dirname, 'src/shared/lib/svgShim.tsx'),
};

const REQUIRE_NATIVE_MODULE_SHIM = path.resolve(
  __dirname,
  'src/shared/lib/requireNativeModuleShim.ts',
);

const upstreamResolveRequest = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (Object.prototype.hasOwnProperty.call(SHIM_MAP, moduleName)) {
    return {
      filePath: SHIM_MAP[moduleName],
      type: 'sourceFile',
    };
  }

  // Intercept internal './requireNativeModule' inside expo-modules-core
  // (but avoid recursion when requireNativeModuleShim.ts itself imports from expo-modules-core)
  if (
    (moduleName === './requireNativeModule' ||
      moduleName === 'expo-modules-core/build/requireNativeModule') &&
    context.originModulePath &&
    !context.originModulePath.endsWith('requireNativeModuleShim.ts') &&
    context.originModulePath.includes('expo-modules-core')
  ) {
    return {
      filePath: REQUIRE_NATIVE_MODULE_SHIM,
      type: 'sourceFile',
    };
  }

  if (upstreamResolveRequest) {
    return upstreamResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
