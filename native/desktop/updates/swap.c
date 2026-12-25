// Build: cc -O2 -Wall -Wextra -Werror swap.c -o cloustra-update-swap
// Exchanges are atomic: neither live path is ever absent. No recursive deletes.
#define _GNU_SOURCE
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#include <linux/fs.h>
#endif

static int private_lock(const char *path) {
  int fd = open(path, O_CREAT | O_RDWR | O_NOFOLLOW, 0600);
  struct stat info;
  if (fd < 0 || fstat(fd, &info) || !S_ISREG(info.st_mode) ||
      info.st_uid != getuid() || info.st_nlink != 1 || (info.st_mode & 077)) {
    fprintf(stderr, "Unsafe update lock file\n");
    if (fd >= 0) close(fd);
    return 1;
  }
  if (flock(fd, LOCK_EX | LOCK_NB)) {
    int status = (errno == EWOULDBLOCK || errno == EAGAIN) ? 77 : 1;
    fprintf(stderr, "Another update worker may still be running\n");
    close(fd);
    return status;
  }
  puts("locked");
  fflush(stdout);
  char buffer[64];
  while (1) {
    ssize_t count = read(STDIN_FILENO, buffer, sizeof(buffer));
    if (count == 0) break;
    if (count < 0 && errno != EINTR) break;
  }
  close(fd);
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 3) { fprintf(stderr, "Usage: swap pathA pathB | swap --lock file\n"); return 1; }
  if (!strcmp(argv[1], "--lock")) return private_lock(argv[2]);
  struct stat left, right;
  if (argv[1][0] != '/' || argv[2][0] != '/' || lstat(argv[1], &left) ||
      lstat(argv[2], &right) || !S_ISDIR(left.st_mode) || !S_ISDIR(right.st_mode) ||
      left.st_uid != getuid() || right.st_uid != getuid() || left.st_dev != right.st_dev ||
      (left.st_mode & 022) || (right.st_mode & 022)) {
    fprintf(stderr, "Unsafe directory exchange paths\n"); return 1;
  }
#ifdef __APPLE__
  int result = renamex_np(argv[1], argv[2], RENAME_SWAP);
#elif defined(__linux__)
  int result = (int)syscall(SYS_renameat2, AT_FDCWD, argv[1], AT_FDCWD, argv[2], RENAME_EXCHANGE);
#else
#error Atomic directory exchange is unavailable on this platform
#endif
  if (result) { perror("atomic directory exchange"); return 1; }
  return 0;
}
