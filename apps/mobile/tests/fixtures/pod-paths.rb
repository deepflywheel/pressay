# frozen_string_literal: true

# Loaded by pod ipc podfile, with actual CocoaPods validation of groups and file references, without copying its implementation.
require 'tmpdir'
require 'fileutils'

Dir.mktmpdir('pressay-pod-paths-') do |root|
  physical = File.join(root, '.pnpm', "safe-area@1_#{'x' * 180}", 'node_modules', 'safe-area')
  logical = File.join(root, 'app 有空格', 'node_modules', 'safe-area')
  FileUtils.mkdir_p(physical)
  FileUtils.mkdir_p(File.dirname(logical))
  File.symlink(physical, logical)
  %w[common/cpp/Header.h common/en.lproj/Localizable.strings common/zh-Hans.lproj/Localizable.strings].each do |name|
    file = File.join(physical, name)
    FileUtils.mkdir_p(File.dirname(file))
    File.write(file, '')
  end

  # Deterministic injection upstream failed: An error occurred during the parsing of the logical base in the original implementation; the realpath of the actual file is retained.
  poison = Module.new do
    define_method(:realdirpath) do |*args|
      raise ArgumentError, 'path name contains null byte' if to_s.start_with?(logical)
      super(*args)
    end
  end
  Pathname.prepend(poison)

  project = Pod::Project.new(File.join(root, 'Pods.xcodeproj'))
  group = project.main_group.new_group('safe-area', logical)
  base = Pathname.new(File.join(logical, 'common'))
  begin
    project.send(:group_for_path_in_group, base.join('cpp/Header.h'), group, true, base)
    raise '上游空字节反例未生效'
  rescue ArgumentError => error
    raise unless error.message == 'path name contains null byte'
  end
  require_relative '../../ios/pod-paths'
  header = project.add_file_reference(base.join('cpp/Header.h'), group, true, base)
  raise '分组丢失 cpp' unless header.parent.display_name == 'cpp'
  raise '分组未保留逻辑路径' unless header.parent.real_path == base.join('cpp')
  expected_file = Pathname.new(File.join(physical, 'common/cpp/Header.h')).realpath
  raise '文件未指向真实路径' unless header.real_path == expected_file
  %w[en zh-Hans].each do |locale|
    project.add_file_reference(base.join("#{locale}.lproj/Localizable.strings"), group, true, base)
  end
  variant = group.children.find { |child| child.isa == 'PBXVariantGroup' }
  locales = variant&.children&.map { |child| child.real_path.dirname.basename.to_s }&.sort
  raise '本地化资源未归入同一 variant group' unless locales == %w[en.lproj zh-Hans.lproj]
  plain = project.add_file_reference(Pathname.new(File.join(physical, 'common/cpp/Header.h')), project.main_group)
  raise '无基目录的 CocoaPods 路径被改变' unless plain.real_path == header.real_path
  begin
    project.send(:group_for_path_in_group, base.join('cpp/Header.h'), group, true, Pathname.new('relative'))
    raise '相对基目录未被拒绝'
  rescue ArgumentError => error
    raise unless error.message.include?('Paths must be absolute')
  end
end

platform :ios, '16.0'
