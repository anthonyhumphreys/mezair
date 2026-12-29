const { withPodfile } = require('expo/config-plugins');

// expo-updates pulls in ReachabilitySwift. Its resource bundle still targets iOS 12,
// which Xcode 27 rejects. Inherit the app's deployment target for that bundle only.
const hook = 'post_install do |installer|';
const fix = `
    installer.pods_project.targets.each do |target|
      next unless target.name == 'ReachabilitySwift-ReachabilitySwift'
      target.build_configurations.each do |config|
        config.build_settings.delete('IPHONEOS_DEPLOYMENT_TARGET')
      end
    end
`;

module.exports = (config) =>
  withPodfile(config, (mod) => {
    const podfile = mod.modResults.contents;
    if (!podfile.includes(hook)) throw new Error('Missing Expo Podfile post_install hook.');
    if (!podfile.includes(fix)) mod.modResults.contents = podfile.replace(hook, hook + fix);
    return mod;
  });
