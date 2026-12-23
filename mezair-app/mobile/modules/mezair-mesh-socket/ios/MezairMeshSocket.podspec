Pod::Spec.new do |s|
  s.name           = 'MezairMeshSocket'
  s.version        = '1.0.0'
  s.summary        = 'Native WebSocket transport for Mezair Companion sessions.'
  s.author         = 'Mezair'
  s.homepage       = 'https://mezair.dev'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/anthonyhumphreys/mezair.git' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.swift"
end
