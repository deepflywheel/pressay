// Compile on macOS and Linux to exercise the same C++ transport across processes.
#include "../../harmony/entry/src/main/cpp/pressay/CaptureStream.h"
#include <cassert>
#include <sys/wait.h>

int main() {
  std::string id = "abcdef00-" + std::to_string(getpid());
  CaptureStream invalid;
  assert(!invalid.openRun("../bad-id", true));
  CaptureStream reader;
  assert(reader.openRun(id, true));
  CaptureStream duplicate;
  assert(!duplicate.openRun(id, true));
  unsigned char buffer[32000];
  assert(reader.pull(buffer, sizeof(buffer)) == 0);
  int pid = fork();
  assert(pid >= 0);
  if (!pid) {
    CaptureStream writer;
    assert(writer.openRun(id, false));
    // Force odd-sized fragments and queueing while the reader is suspended.
    for (int i = 0; i < 256; ++i) {
      for (int j = 0; j < 3001; ++j)
        buffer[j] = (i * 3001 + j) % 251;
      assert(writer.push(buffer, 3001) >= 0);
    }
    int remaining;
    while ((remaining = writer.push(nullptr, 0)) > 0)
      usleep(1000);
    assert(remaining == 0);
    _exit(0);
  }
  usleep(100000);
  int total = 0;
  for (;;) {
    int count = reader.pull(buffer, sizeof(buffer));
    if (count < 0)
      break;
    if (!count)
      usleep(1000);
    assert(count % 2 == 0);
    for (int i = 0; i < count; ++i)
      assert(buffer[i] == (total + i) % 251);
    total += count;
  }
  int status;
  assert(waitpid(pid, &status, 0) == pid && status == 0);
  assert(total == 256 * 3001);
}
