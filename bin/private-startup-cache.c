/* Test-only macOS file-page-cache control for generated startup fixtures.
 * No application call sites, global cache purge or writable file mapping.
 * Apple msync(2): https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/msync.2.html
 * Apple mincore(2): https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/mincore.2.html
 */
#include <sys/mman.h>
#include <sys/stat.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pwd.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#ifndef __APPLE__
#error This fixture helper is supported only on macOS.
#endif

#define MAX_FILES 512
#define MAX_FILE_BYTES (256ULL * 1024ULL * 1024ULL)
#define MAX_TOTAL_BYTES (1024ULL * 1024ULL * 1024ULL)
#define MARKER ".private-startup-synthetic"
#define MARKER_CONTENT "theatrum-private-startup-synthetic-v1\n"

static void fail(const char *message) {
  fprintf(stderr, "Fixture cache helper: %s (errno %d)\n", message, errno);
  exit(1);
}

static int same_file(const struct stat *left, const struct stat *right) {
  return left->st_dev == right->st_dev && left->st_ino == right->st_ino &&
    left->st_size == right->st_size && left->st_nlink == right->st_nlink &&
    left->st_mtimespec.tv_sec == right->st_mtimespec.tv_sec &&
    left->st_mtimespec.tv_nsec == right->st_mtimespec.tv_nsec &&
    left->st_ctimespec.tv_sec == right->st_ctimespec.tv_sec &&
    left->st_ctimespec.tv_nsec == right->st_ctimespec.tv_nsec;
}

/* Descend with descriptors so no path component may follow a symlink. */
static int open_beneath(int directory, const char *relative, int final_directory) {
  if (!*relative || *relative == '/' || strlen(relative) >= PATH_MAX ||
      relative[strlen(relative) - 1] == '/' || strstr(relative, "//")) {
    errno = EINVAL;
    fail("invalid relative fixture path");
  }
  char path[PATH_MAX];
  strcpy(path, relative);
  int current = dup(directory);
  if (current < 0) fail("duplicate directory descriptor");
  char *remaining = path;
  char *part;
  while ((part = strsep(&remaining, "/"))) {
    if (!*part || !strcmp(part, ".") || !strcmp(part, "..")) {
      errno = EINVAL;
      fail("invalid fixture path component");
    }
    const int is_directory = remaining != NULL || final_directory;
    int next = openat(current, part, O_RDONLY | O_NOFOLLOW | O_CLOEXEC |
      O_NONBLOCK | (is_directory ? O_DIRECTORY : 0));
    if (next < 0) fail("open fixture path without following links");
    if (close(current) != 0) fail("close directory descriptor");
    current = next;
  }
  return current;
}

static size_t resident(void *mapping, size_t length, size_t page_size) {
  const size_t pages = (length + page_size - 1) / page_size;
  unsigned char *vector = calloc(pages, 1);
  if (!vector) fail("allocate residency vector");
  if (mincore(mapping, length, (char *)vector) != 0) fail("inspect file page residency");
  size_t count = 0;
  for (size_t index = 0; index < pages; index++) count += (vector[index] & MINCORE_INCORE) != 0;
  free(vector);
  return count;
}

int main(int argc, char **argv) {
  if (argc < 4 || argc > MAX_FILES + 3 ||
      (strcmp(argv[1], "inspect") && strcmp(argv[1], "evict") && strcmp(argv[1], "warm"))) {
    errno = EINVAL;
    fail("usage: helper inspect|evict|warm synthetic-root relative-file...");
  }
  char cwd[PATH_MAX];
  if (!getcwd(cwd, sizeof(cwd))) fail("read workspace directory");
  // Use the account home even when a test profile overrides HOME.
  const struct passwd *account = getpwuid(geteuid());
  if (!account || !account->pw_dir || account->pw_dir[0] != '/') {
    fail("resolve workspace account");
  }
  char workspace[PATH_MAX];
  const int length = snprintf(workspace, sizeof(workspace), "%s/Workspace/", account->pw_dir);
  if (length < 0 || (size_t)length >= sizeof(workspace)) {
    errno = ENAMETOOLONG;
    fail("resolve workspace directory");
  }
  if (strncmp(cwd, workspace, strlen(workspace)) || strlen(cwd) + 5 >= PATH_MAX) {
    errno = EINVAL;
    fail("working directory must be an authorized workspace repository");
  }
  char prefix[PATH_MAX];
  snprintf(prefix, sizeof(prefix), "%s/tmp/", cwd);
  const size_t prefix_length = strlen(prefix);
  if (strncmp(argv[2], prefix, prefix_length) ||
      (strncmp(argv[2] + prefix_length, "private-startup-native-", 23) &&
       strncmp(argv[2] + prefix_length, "private-cold-cache-stage/", 25))) {
    errno = EINVAL;
    fail("root must be a generated startup fixture beneath repository tmp");
  }
  int cwd_fd = open(cwd, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (cwd_fd < 0) fail("open repository directory");
  int root = open_beneath(cwd_fd, argv[2] + strlen(cwd) + 1, 1);
  if (close(cwd_fd) != 0) fail("close repository descriptor");
  int marker = open_beneath(root, MARKER, 0);
  char marker_bytes[sizeof(MARKER_CONTENT)];
  struct stat marker_stat;
  if (fstat(marker, &marker_stat) != 0 || !S_ISREG(marker_stat.st_mode) ||
      marker_stat.st_uid != geteuid() || marker_stat.st_nlink != 1 ||
      marker_stat.st_size != sizeof(MARKER_CONTENT) - 1 ||
      read(marker, marker_bytes, sizeof(marker_bytes)) != sizeof(MARKER_CONTENT) - 1 ||
      memcmp(marker_bytes, MARKER_CONTENT, sizeof(MARKER_CONTENT) - 1)) {
    errno = EINVAL;
    fail("missing valid synthetic fixture marker");
  }
  if (close(marker) != 0) fail("close marker descriptor");
  const long page_size_value = sysconf(_SC_PAGESIZE);
  if (page_size_value <= 0) fail("read system page size");
  const size_t page_size = (size_t)page_size_value;
  int descriptors[MAX_FILES];
  struct stat stats[MAX_FILES];
  uint64_t total = 0;
  const int files = argc - 3;
  /* Validate every supplied target before warming or evicting any target. */
  for (int index = 0; index < files; index++) {
    descriptors[index] = open_beneath(root, argv[index + 3], 0);
    if (fstat(descriptors[index], &stats[index]) != 0 || !S_ISREG(stats[index].st_mode) ||
        stats[index].st_uid != geteuid() || stats[index].st_nlink != 1 ||
        stats[index].st_size <= 0 || (uint64_t)stats[index].st_size > MAX_FILE_BYTES) {
      errno = EINVAL;
      fail("target must be a bounded, owned, nonempty regular file without hardlinks");
    }
    for (int prior = 0; prior < index; prior++) {
      if (stats[prior].st_dev == stats[index].st_dev && stats[prior].st_ino == stats[index].st_ino) {
        errno = EINVAL;
        fail("duplicate fixture target");
      }
    }
    total += (uint64_t)stats[index].st_size;
    if (total > MAX_TOTAL_BYTES) {
      errno = EINVAL;
      fail("fixture targets exceed total byte limit");
    }
  }
  printf("{\"operation\":\"%s\",\"pageSize\":%zu,\"totalBytes\":%llu,\"files\":[",
    argv[1], page_size, (unsigned long long)total);
  size_t remaining_resident = 0;
  for (int index = 0; index < files; index++) {
    const size_t length = (size_t)stats[index].st_size;
    void *mapping = mmap(NULL, length, PROT_READ, MAP_SHARED, descriptors[index], 0);
    if (mapping == MAP_FAILED) fail("map fixture read-only");
    const size_t before = resident(mapping, length, page_size);
    if (!strcmp(argv[1], "evict")) {
      if (msync(mapping, length, MS_SYNC | MS_INVALIDATE) != 0) fail("invalidate fixture file pages");
    } else if (!strcmp(argv[1], "warm")) {
      unsigned char *buffer = malloc(1024 * 1024);
      if (!buffer) fail("allocate read buffer");
      off_t position = 0;
      while (position < stats[index].st_size) {
        const size_t wanted = (size_t)(stats[index].st_size - position) < 1024 * 1024 ?
          (size_t)(stats[index].st_size - position) : 1024 * 1024;
        ssize_t count = pread(descriptors[index], buffer, wanted, position);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) fail("read fixture to warm file pages");
        position += count;
      }
      free(buffer);
    }
    const size_t after = resident(mapping, length, page_size);
    remaining_resident += after;
    struct stat after_stat;
    if (fstat(descriptors[index], &after_stat) != 0 || !same_file(&stats[index], &after_stat)) {
      errno = EINVAL;
      fail("fixture changed while measuring cache state");
    }
    if (munmap(mapping, length) != 0) fail("unmap fixture");
    if (close(descriptors[index]) != 0) fail("close fixture descriptor");
    printf("%s{\"index\":%d,\"bytes\":%zu,\"pages\":%zu,\"residentBefore\":%zu,\"residentAfter\":%zu}",
      index ? "," : "", index, length, (length + page_size - 1) / page_size, before, after);
  }
  if (close(root) != 0) fail("close fixture root");
  printf("],\"residentAfter\":%zu}\n", remaining_resident);
  if (!strcmp(argv[1], "evict") && remaining_resident) {
    errno = EBUSY;
    fail("file pages remain resident after invalidation");
  }
  return 0;
}
