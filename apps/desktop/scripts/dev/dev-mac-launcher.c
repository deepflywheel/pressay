// Local development only. Chromium uses the same macOS responsibility API:
// https://github.com/chromium/chromium/blob/main/base/process/launch_mac.cc
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

extern char **environ;
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t, int);

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "pressay-dev: missing executable\n");
    return 64;
  }
  posix_spawnattr_t attributes;
  int error = posix_spawnattr_init(&attributes);
  if (error == 0) {
    error = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETEXEC);
    if (error == 0)
      error = responsibility_spawnattrs_setdisclaim(&attributes, 1);
    // SETEXEC keeps the PID and inherited Node IPC descriptor. No intermediate
    // parent remains to absorb signals or hide Electron's exit status.
    pid_t pid;
    if (error == 0)
      error = posix_spawn(&pid, argv[1], NULL, &attributes, &argv[1], environ);
    posix_spawnattr_destroy(&attributes);
  }
  fprintf(stderr, "pressay-dev: independent permission identity launch failed: %s\n",
          strerror(error));
  return 71;
}
