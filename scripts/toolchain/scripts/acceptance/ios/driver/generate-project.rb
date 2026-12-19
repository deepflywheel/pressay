# Generates the Xcode project for the on-device acceptance driver.
#   DF_DEVELOPMENT_TEAM=<team id> ruby generate-project.rb <output directory>
require 'fileutils'
require 'xcodeproj'

team = ENV.fetch('DF_DEVELOPMENT_TEAM')
output = File.expand_path(ARGV.fetch(0))
FileUtils.mkdir_p(output)
%w[Host UITests].each { |name| FileUtils.cp_r(File.join(__dir__, name), output, remove_destination: true) }
path = File.join(output, 'PressayDriver.xcodeproj')
FileUtils.rm_rf(path)
project = Xcodeproj::Project.new(path)
host = project.new_target(:application, 'DriverHost', :ios, '17.0')
tests = project.new_target(:ui_test_bundle, 'DriverUITests', :ios, '17.0')
tests.add_dependency(host)
host_group = project.new_group('Host', 'Host')
tests_group = project.new_group('UITests', 'UITests')
host.add_file_references([host_group.new_file('App.swift')])
tests.add_file_references([tests_group.new_file('DriverUITests.swift'), tests_group.new_file('Quiescence.m')])
{ host => 'com.deepflywheel.acceptance.driverhost', tests => 'com.deepflywheel.acceptance.driveruitests' }.each do |target, id|
  target.build_configurations.each do |configuration|
    configuration.build_settings.merge!(
      'PRODUCT_BUNDLE_IDENTIFIER' => id, 'DEVELOPMENT_TEAM' => team, 'CODE_SIGN_STYLE' => 'Automatic',
      'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0', 'TARGETED_DEVICE_FAMILY' => '1,2',
      'IPHONEOS_DEPLOYMENT_TARGET' => '17.0', 'INFOPLIST_KEY_UILaunchScreen_Generation' => 'YES',
      'CURRENT_PROJECT_VERSION' => '1', 'MARKETING_VERSION' => '1.0'
    )
  end
end
tests.build_configurations.each { |configuration| configuration.build_settings['TEST_TARGET_NAME'] = 'DriverHost' }
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(host)
scheme.add_test_target(tests)
scheme.set_launch_target(host)
scheme.save_as(path, 'DriverUITests', true)
project.save
