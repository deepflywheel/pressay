# frozen_string_literal: true

require 'pathname'

# CocoaPods#12798: pnpm's long symbolic link handling triggers an empty byte exception in Pathname#realdirpath.
# Only the local Pod groups are allowed to retain the declared paths; the actual file references in CocoaPods remain unchanged compared to the .lproj algorithm.
# https://github.com/CocoaPods/CocoaPods/issues/12798
module PressayPodPaths
  class GroupBase < Pathname
    def realdirpath(_base_directory = nil)
      cleanpath
    end
  end

  module ProjectGroups
    private

    def group_for_path_in_group(absolute_pathname, group, reflect_file_system_structure, base_path = nil)
      lexical_base = base_path && GroupBase.new(base_path.to_s)
      super(absolute_pathname, group, reflect_file_system_structure, lexical_base)
    end
  end
end

Pod::Project.prepend(PressayPodPaths::ProjectGroups)
