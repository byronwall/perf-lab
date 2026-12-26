/* A native program with three known faults, each in its own phase and its own function.
   cc -g -O1 -fno-omit-frame-pointer -o faulty faulty.c ;  ./faulty DIR
   disk_fault:  writes 2,000 records of 4 KB and calls fsync after each one (2,000 fsync, 8 MB), then reads the file back 16 bytes at a time (512,000 read calls).
   lock_fault:  4 threads each take one mutex 100 times and sleep 2 ms while they hold it (400 holds, 800 ms held; 3 of 4 threads wait at any time).
   alloc_fault: 20,000 times: malloc 256 KB, fill it, free (5.1 GB allocated, never more than 256 KB live). Then leaks 100 MB in 100 blocks.
   Prints one line for each phase with its wall time. */
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static double ms(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6; }
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static long shared;

__attribute__((noinline)) static void write_records(const char *path) {
  char rec[4096]; memset(rec, 'x', sizeof rec);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  for (int i = 0; i < 2000; i++) { (void)!write(fd, rec, sizeof rec); fsync(fd); }
  close(fd);
}
__attribute__((noinline)) static long read_small(const char *path) {
  char b[16]; long sum = 0; ssize_t n; int fd = open(path, O_RDONLY);
  while ((n = read(fd, b, sizeof b)) > 0) sum += b[0];
  close(fd); return sum;
}
__attribute__((noinline)) static void disk_fault(const char *dir) { char p[1024]; snprintf(p, sizeof p, "%s/faulty.dat", dir); write_records(p); shared += read_small(p); unlink(p); }

__attribute__((noinline)) static void *hold_and_sleep(void *arg) {
  for (int i = 0; i < 100; i++) { pthread_mutex_lock(&mu); usleep(2000); shared++; pthread_mutex_unlock(&mu); }
  return arg;
}
__attribute__((noinline)) static void lock_fault(void) { pthread_t t[4]; for (int i = 0; i < 4; i++) pthread_create(&t[i], 0, hold_and_sleep, 0); for (int i = 0; i < 4; i++) pthread_join(t[i], 0); }

__attribute__((noinline)) static void churn(void) { for (int i = 0; i < 20000; i++) { char *p = malloc(256 << 10); memset(p, i, 256 << 10); shared += p[4096]; free(p); } }
__attribute__((noinline)) static void leak(void) { for (int i = 0; i < 100; i++) { char *p = malloc(1 << 20); memset(p, 1, 1 << 20); shared += p[7]; } }
__attribute__((noinline)) static void alloc_fault(void) { churn(); leak(); }

int main(int argc, char **argv) {
  const char *dir = argc > 1 ? argv[1] : "."; double t = ms(), u;
  disk_fault(dir);  u = ms(); printf("disk_fault %.0f ms\n", u - t); t = u;
  lock_fault();     u = ms(); printf("lock_fault %.0f ms\n", u - t); t = u;
  alloc_fault();    u = ms(); printf("alloc_fault %.0f ms\n", u - t); t = u;
  if (argc > 2) sleep(atoi(argv[2])); /* stay alive, for a tool that looks at the end */
  printf("shared %ld\n", shared); return 0;
}
