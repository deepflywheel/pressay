#pragma once

#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

/**
 * Librime Session Core (the product behavior Method
 * Engine).
 *
 * Unique implementations of engines for both iOS and Android: iOS uses the Objective-C++ framework
 * to access this file, while Android uses JNI to do so. The shell only performs type conversion and
 * must not copy any judgments here.
 *
 * The engine is only responsible for performing the “encoding from string to candidate list”
 * process. After each operation, the caller retrieves a complete snapshot. Do not hold a separate
 * copy of the buffer outside. Keyboard extension will never be deployed: start_maintenance and
 * deploy are not called here. The compiled output is produced during the build process by
 * scripts/build-rime-schema.mjs and is delivered as a read-only file with the package.
 */
namespace pressay::ime {

struct Candidate {
  std::string text;
  std::string comment;
};

/// The complete state after one operation. `commit` is the text that will be displayed after this
/// operation; an empty string indicates none.
struct Snapshot {
  bool ready = false;
  std::string input;
  std::string preedit;
  std::vector<Candidate> candidates;
  int pageNo = 0;
  bool isLastPage = true;
  int highlighted = 0;
  std::string commit;

  bool composing() const { return !input.empty(); }
  /// The unique line format shared by the two-side shell and the keyboard interface; the field
  /// names are the same as the field names on the JS side `ImeSnapshot`.
  std::string toJson() const;
};

class Session {
public:
  /**
   * Process-level initialization, repeated calls only take effect once.
   * `sharedDir` is a read-only directory for the package, with `build/` containing the compiled
   * output. `userDir` is a writable directory. The current scheme does not include user word
   * frequency, so it only contains the runtime files of librime.
   */
  static bool initialize(const std::string &sharedDir, const std::string &userDir);

  explicit Session(const std::string &schemaId);
  ~Session();
  Session(const Session &) = delete;
  Session &operator=(const Session &) = delete;

  Snapshot snapshot();
  /// Only letters from a–z and apostrophes are accepted; other characters are not processed by the
  /// engine and are handled by the caller using regular keys.
  Snapshot type(char letter);
  /// Delete one letter from the group character buffer; return an ungrouped snapshot when the
  /// buffer is empty, and the caller deletes the host text.
  Snapshot backspace();
  /// Current screen page highlight candidate (semantic of space); original screen encoding string
  /// when no candidate exists.
  Snapshot confirm();
  /// This page has `index` candidates; when partial consumption occurs, the buffer retains the
  /// remaining code.
  Snapshot select(int index);
  /// Original screen coding string and clear buffer (semantic of return in group words).
  Snapshot commitRaw();
  Snapshot changePage(bool backward);
  Snapshot clear();

private:
  Snapshot read(std::string commit);
  std::string takeCommit();

  std::uintptr_t session_ = 0;
  std::mutex mutex_;
};

} // namespace pressay::ime
