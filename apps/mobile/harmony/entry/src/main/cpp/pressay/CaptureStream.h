#pragma once

#include <algorithm>
#include <cerrno>
#include <cstddef>
#include <cstdio>
#include <fcntl.h>
#include <string>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <vector>

// A single confirmed run. The keyboard listens before asking EntryAbility to
// capture. An unrelated process cannot inject samples or receive microphone data.
class CaptureStream {
  int listener = -1;
  int peer = -1;
  std::vector<unsigned char> pending;
  size_t sent = 0;
  int odd = -1;
#ifdef __APPLE__
  std::string boundPath;
#endif
  static bool prepare(int fd) {
    if (fd < 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 || fcntl(fd, F_SETFL, O_NONBLOCK) < 0)
      return false;
#ifdef __APPLE__
    int one = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one)))
      return false;
#endif
    return true;
  }

  static bool trusted(int fd) {
#ifdef __APPLE__
    uid_t uid;
    gid_t gid;
    return getpeereid(fd, &uid, &gid) == 0 && uid == getuid();
#else
    struct ucred cred{};
    socklen_t size = sizeof(cred);
    return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &cred, &size) == 0 && size == sizeof(cred) &&
           cred.uid == getuid();
#endif
  }

public:
  CaptureStream() = default;
  CaptureStream(const CaptureStream &) = delete;
  CaptureStream &operator=(const CaptureStream &) = delete;
  ~CaptureStream() {
    if (listener >= 0)
      close(listener);
    if (peer >= 0)
      close(peer);
#ifdef __APPLE__
    if (!boundPath.empty())
      unlink(boundPath.c_str());
#endif
  }

  bool openRun(const std::string &id, bool reader) {
    if (id.size() < 8 || id.size() > 64 ||
        id.find_first_not_of("0123456789abcdefABCDEF-") != std::string::npos)
      return false;
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
#ifdef __APPLE__
    // Desktop harness: macOS has no abstract namespace.
    auto name = "/tmp/pressay-" + std::to_string(getuid()) + "-" + id;
    std::copy(name.begin(), name.end(), address.sun_path);
    socklen_t length = sizeof(address);
#else
    // HarmonyOS: the leading NUL selects the kernel's abstract namespace.
    auto name = "pressay-" + std::to_string(getuid()) + "-" + id;
    std::copy(name.begin(), name.end(), address.sun_path + 1);
    socklen_t length = offsetof(sockaddr_un, sun_path) + 1 + name.size();
#endif
    auto *addr = reinterpret_cast<sockaddr *>(&address);
    if (reader) {
      listener = socket(AF_UNIX, SOCK_STREAM, 0);
      if (!prepare(listener) || bind(listener, addr, length))
        return false;
#ifdef __APPLE__
      boundPath = name;
#endif
      return listen(listener, 2) == 0;
    }
    peer = socket(AF_UNIX, SOCK_STREAM, 0);
    return prepare(peer) && connect(peer, addr, length) == 0 && trusted(peer);
  }

  // A stalled keyboard can resume up to the heartbeat deadline. Never block
  // the audio callback or drop a partial send. A zero-size push pumps the queue.
  int push(const unsigned char *bytes, size_t size) {
    if (peer < 0 || size + pending.size() - sent > 1024 * 1024)
      return -1;
    if (size) {
      if (sent) {
        pending.erase(pending.begin(), pending.begin() + sent);
        sent = 0;
      }
      pending.insert(pending.end(), bytes, bytes + size);
    }
    while (sent < pending.size()) {
      auto n = send(peer, pending.data() + sent, pending.size() - sent, MSG_NOSIGNAL);
      if (n < 0 && errno == EINTR)
        continue;
      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
        break;
      if (n <= 0)
        return -1;
      sent += n;
    }
    if (sent == pending.size()) {
      pending.clear();
      sent = 0;
    }
    return static_cast<int>(pending.size() - sent);
  }

  // Zero means try again, negative means disconnected. Deliver whole S16 samples.
  int pull(unsigned char *bytes, size_t capacity) {
    if (peer < 0) {
      int fd = accept(listener, nullptr, nullptr);
      if (fd < 0)
        return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 0 : -1;
      if (!prepare(fd) || !trusted(fd)) {
        close(fd);
        return 0;
      }
      peer = fd;
      close(listener);
      listener = -1;
    }
    int prefix = odd >= 0 ? 1 : 0;
    if (prefix)
      bytes[0] = static_cast<unsigned char>(odd);
    auto n = recv(peer, bytes + prefix, capacity - prefix, 0);
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR))
      return 0;
    if (n <= 0)
      return -1;
    n += prefix;
    odd = n % 2 ? bytes[n - 1] : -1;
    return static_cast<int>(n - n % 2);
  }
};
