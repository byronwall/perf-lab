/* Keeps the samples of sampler.c in shared memory, which no search of files can find, and which stays when a program ends in any way.
   src/native.ts builds and starts this before the program. It is a process of its own so that nothing is left when perfly is killed.

   Use: keeper <name>. It makes the memory <name>, which counts the processes, and writes a line to stdout. Each sampler then makes <name>-<n>.
   At the end of stdin it removes every name and writes each text and a zero byte to descriptor 3, and where each one begins to stdout. */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define CLOSED (1u << 30) /* also in sampler.c */

static int put(const char *text, size_t n) {
    while (n) {
        ssize_t w = write(3, text, n < 1 << 30 ? n : 1 << 30);
        if (w <= 0 && errno != EINTR) return 1;
        if (w > 0) text += w, n -= (size_t)w;
    }
    return 0;
}

int main(int argc, char **argv) {
    char c, name[64];
    signal(SIGPIPE, SIG_IGN); /* perfly can be gone, */
    signal(SIGXFSZ, SIG_IGN); /* and its limit for a file is also ours: then a write fails, and the names still go */
    int fd = argc == 2 ? shm_open(argv[1], O_RDWR | O_CREAT | O_EXCL, 0600) : -1;
    if (fd < 0) return perror("shared memory"), 1;
    _Atomic unsigned *count = ftruncate(fd, 4096) ? MAP_FAILED : mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (count == MAP_FAILED) return perror("shared memory"), shm_unlink(argv[1]), 1;
    puts("ready");
    fflush(stdout);
    while (read(0, &c, 1) > 0) {}
    shm_unlink(argv[1]);
    unsigned all = atomic_exchange(count, CLOSED);
    char **texts = calloc(all + 1, sizeof *texts);
    size_t *sizes = calloc(all + 1, sizeof *sizes);
    int failed = !texts || !sizes;
    /* First every name goes. Nothing is written before that, so a reader that is gone or a full disk cannot leave a name behind. */
    for (unsigned i = 0; i < all; i++) {
        struct stat s;
        snprintf(name, sizeof name, "%s-%u", argv[1], i);
        if ((fd = shm_open(name, O_RDONLY)) < 0) continue;
        shm_unlink(name);
        if (!failed && !fstat(fd, &s) && s.st_size) {
            void *text = mmap(NULL, (size_t)s.st_size, PROT_READ, MAP_SHARED, fd, 0);
            if (text == MAP_FAILED) perror("the samples could not be read"), failed = 1; else texts[i] = text, sizes[i] = (size_t)s.st_size;
        }
        close(fd);
    }
    off_t at = 0;
    for (unsigned i = 0; i < all && !failed; i++) {
        if (!texts[i]) continue;
        /* A process that still runs can write over the zero at any time, so the text is what comes before it now, and the zero in the file is our own. */
        char *end = memchr(texts[i], 0, sizes[i]);
        size_t n = end ? (size_t)(end - texts[i]) : sizes[i];
        if (put(texts[i], n) || put("", 1)) { perror("the samples could not be written"); failed = 1; break; }
        /* It is said only when it is there whole. When nobody listens, the rest is not needed. */
        printf("%lld\n", at);
        if (fflush(stdout)) failed = 1;
        at += (off_t)n + 1;
        munmap(texts[i], sizes[i]);
    }
    return failed;
}
