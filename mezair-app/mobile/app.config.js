// The same config is evaluated for EAS Update, EAS Build and local Expo prebuild.
module.exports = ({ config }) => {
  const projectId = process.env.MEZAIR_EAS_PROJECT_ID?.trim();
  const profile = process.env.EAS_BUILD_PROFILE;
  if (!projectId && !profile) {
    return { ...config, updates: { enabled: false } };
  }
  if (!projectId || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(projectId)) {
    throw new Error('Set MEZAIR_EAS_PROJECT_ID to the Companion Expo project UUID.');
  }

  const environment = process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV;
  if (environment !== 'staging' && environment !== 'production') {
    throw new Error('Choose staging or production for EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV.');
  }
  const channel = environment === 'staging' ? 'preview' : 'production';
  if (profile && profile !== channel) {
    throw new Error('The Companion build profile does not match the hosted environment.');
  }

  return {
    ...config,
    extra: { ...config.extra, eas: { ...config.extra?.eas, projectId } },
    updates: {
      enabled: true,
      url: `https://u.expo.dev/${projectId}`,
      requestHeaders: { 'expo-channel-name': channel },
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
    },
  };
};
