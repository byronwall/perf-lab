/* Keeps the samples of sampler.c in shared memory, which no search of files can find, and which stays when a program ends in any way.
   src/native.ts builds and starts this before the program. It is a process of its own so that nothing is left when perfly is killed.

   Use: keeper <name>. It makes the memory <name>, which counts the processes, and writes a line to stdout. Each sampler then makes <name>-<n>.
   At the end of stdin it removes every name and writes each text and a zero byte to descriptor 3, and where each one begins to stdout. */
#include <fcntl.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define CLOSED (1u << 30) /* also in sampler.c */

int main(int argc, char **argv) {
    char c, name[64];
    int fd = argc == 2 ? shm_open(argv[1], O_RDWR | O_CREAT | O_EXCL, 0600) : -1;
    if (fd < 0) return perror("shared memory"), 1;
    _Atomic unsigned *count = ftruncate(fd, 4096) ? MAP_FAILED : mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (count == MAP_FAILED) return perror("shared memory"), shm_unlink(argv[1]), 1;
    puts("ready");
    fflush(stdout);
    while (read(0, &c, 1) > 0) {}
    shm_unlink(argv[1]);
    unsigned all = atomic_exchange(count, CLOSED);
    off_t at = 0;
    int failed = 0;
    for (unsigned i = 0; i < all; i++) {
        struct stat s;
        snprintf(name, sizeof name, "%s-%u", argv[1], i);
        if ((fd = shm_open(name, O_RDONLY)) < 0) continue;
        shm_unlink(name);
        char *text = !failed && !fstat(fd, &s) && s.st_size ? mmap(NULL, (size_t)s.st_size, PROT_READ, MAP_SHARED, fd, 0) : MAP_FAILED;
        close(fd);
        if (text == MAP_FAILED) continue;
        char *end = memchr(text, 0, (size_t)s.st_size);
        size_t n = end ? (size_t)(end - text) + 1 : (size_t)s.st_size;
        printf("%lld\n", at);
        for (size_t done = 0; done < n && !failed;) {
            ssize_t w = write(3, text + done, n - done < 1 << 30 ? n - done : 1 << 30);
            if (w <= 0) perror("the samples could not be written"), failed = 1; else done += (size_t)w, at += w;
        }
        munmap(text, (size_t)s.st_size);
    }
    return failed;
}
