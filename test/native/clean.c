/* The same work as faulty.c with the faults taken out: one write and one fsync, reads of 64 KB, no lock that is held in a sleep
   (each thread sleeps on its own), one buffer in place of 20,000. cc -g -O1 -fno-omit-frame-pointer -o clean clean.c ; ./clean DIR */
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static double ms(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6; }
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER; static long shared;
__attribute__((noinline)) static void disk(const char *dir) {
  char p[1024]; snprintf(p, sizeof p, "%s/clean.dat", dir); static char rec[4096 * 2000]; memset(rec, 'x', sizeof rec);
  int fd = open(p, O_WRONLY | O_CREAT | O_TRUNC, 0644); (void)!write(fd, rec, sizeof rec); fsync(fd); close(fd);
  static char b[65536]; ssize_t n; fd = open(p, O_RDONLY); while ((n = read(fd, b, sizeof b)) > 0) shared += b[0]; close(fd); unlink(p);
}
__attribute__((noinline)) static void *work(void *arg) { for (int i = 0; i < 100; i++) { usleep(2000); pthread_mutex_lock(&mu); shared++; pthread_mutex_unlock(&mu); } return arg; }
__attribute__((noinline)) static void threads(void) { pthread_t t[4]; for (int i = 0; i < 4; i++) pthread_create(&t[i], 0, work, 0); for (int i = 0; i < 4; i++) pthread_join(t[i], 0); }
__attribute__((noinline)) static void fill(void) { char *p = malloc(256 << 10); for (int i = 0; i < 20000; i++) { memset(p, i, 256 << 10); shared += p[4096]; } free(p); }
int main(int argc, char **argv) {
  double t = ms(), u; disk(argc > 1 ? argv[1] : "."); u = ms(); printf("disk %.0f ms\n", u - t); t = u;
  threads(); u = ms(); printf("threads %.0f ms\n", u - t); t = u; fill(); u = ms(); printf("fill %.0f ms\n", u - t);
  printf("shared %ld\n", shared); return 3;
}
