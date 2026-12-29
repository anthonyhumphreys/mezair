// The config plugins copy these native sources and read these flags during prebuild.
// They aren't dependencies that Expo autolinking can discover.
module.exports = {
  // Kotlin leaves a per-compilation session marker in the plugin while Gradle
  // computes the APK fingerprint. It is gone when EAS Update computes its own.
  ignorePaths: ['**/*-gradle-plugin/.kotlin/sessions/**'],
  // masked-view's Gradle script removes this attribute in place on AGP 7+.
  // Normalize just that edit so a clean publisher sees the same native inputs.
  fileHookTransform(source, chunk) {
    if (
      chunk &&
      source.type === 'file' &&
      source.filePath.endsWith(
        '/@react-native-masked-view/masked-view/android/src/main/AndroidManifest.xml',
      )
    ) {
      return chunk.toString().replace('package="org.reactnative.maskedview"', '');
    }
    return chunk;
  },
  extraSources: [
    { type: 'dir', filePath: 'plugins/drive', reasons: ['driveModeSources'] },
    {
      type: 'contents',
      id: 'companionNativeFeatures',
      contents: JSON.stringify({
        carPlay: process.env.MEZAIR_ENABLE_CARPLAY !== 'false',
        shortcuts: process.env.MEZAIR_ENABLE_SIRI_SHORTCUTS !== 'false',
        notifications: process.env.MEZAIR_ENABLE_APNS === 'true',
      }),
      reasons: ['companionConfigPlugins'],
    },
  ],
};
