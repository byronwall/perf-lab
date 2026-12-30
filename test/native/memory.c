// `memory new`: the kernel gives a page at each first touch. `memory calls`: many small system calls, which are kernel time too, and no memory.
#include <fcntl.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
__attribute__((noinline)) long fill(size_t n, int times) { long s = 0; for (int k = 0; k < times; k++) { char *p = mmap(0, n, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0); for (size_t i = 0; i < n; i += 16384) p[i] = 1; s += p[n / 2]; munmap(p, n); } return s; }
__attribute__((noinline)) long ask(int fd, int times) { long s = 0; char b[1]; for (int i = 0; i < times; i++) s += pread(fd, b, 1, 0); return s; }
int main(int argc, char **argv) { return argc > 1 && !strcmp(argv[1], "new") ? fill((size_t)200 << 20, 16) != 16 : ask(open("/etc/hosts", O_RDONLY), 800000) != 800000; }
