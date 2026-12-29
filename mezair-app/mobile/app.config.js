// The same config is evaluated for EAS Update, EAS Build and local Expo prebuild.
module.exports = ({ config }) => {
  const projectId = config.extra?.eas?.projectId;
  if (!projectId || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(projectId)) {
    throw new Error('Set extra.eas.projectId in app.json to the Mezair Expo project UUID.');
  }
  const previousId = process.env.MEZAIR_EAS_PROJECT_ID?.trim();
  if (previousId && previousId !== projectId) {
    throw new Error('MEZAIR_EAS_PROJECT_ID does not match @mezair/mezair. Remove the override.');
  }

  const profile = process.env.EAS_BUILD_PROFILE;
  const environment = process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV;
  if (!environment && !profile && !previousId) {
    return { ...config, updates: { enabled: false } };
  }
  if (environment !== 'staging' && environment !== 'production') {
    throw new Error('Choose staging or production for EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV.');
  }
  const channel = environment === 'staging' ? 'preview' : 'production';
  if (profile && profile !== channel) {
    throw new Error('The Mezair build profile does not match the hosted environment.');
  }

  return {
    ...config,
    updates: {
      enabled: true,
      url: `https://u.expo.dev/${projectId}`,
      requestHeaders: { 'expo-channel-name': channel },
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
    },
  };
};
