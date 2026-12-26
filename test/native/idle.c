/* 3 threads sleep and never end. One worker reads a pipe for 500 ms in send_report, and main waits for the worker. */
#include <pthread.h>
#include <unistd.h>
static int p[2];
static void *idle(void *a) { sleep(100); return a; }
__attribute__((noinline)) static void send_report(void) { char c; (void)!read(p[0], &c, 1); __asm__(""); }
static void *work(void *a) { send_report(); return a; }
int main(void) {
  pthread_t t; (void)!pipe(p); for (int i = 0; i < 3; i++) pthread_create(&t, 0, idle, 0);
  if (!fork()) { usleep(500000); (void)!write(p[1], "x", 1); _exit(0); }
  pthread_create(&t, 0, work, 0); pthread_join(t, 0); return 0;
}
