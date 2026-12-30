/* Main waits on a condition until a worker has done its part, and then sleeps while a second thread computes something that nobody waits for.
   With "alone", only the second half runs: main sleeps, so the work of the other thread is on no path. */
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t c = PTHREAD_COND_INITIALIZER; static int done; static volatile uint64_t sink;
static void spin(long n) { uint64_t x = 88172645463325252ull; while (n--) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; } sink += x; }
__attribute__((noinline)) static void needed_part(void) { spin(200000000); sink++; }
__attribute__((noinline)) static void spare_part(void) { spin(100000000); sink++; }
static void *worker(void *a) { needed_part(); pthread_mutex_lock(&m); done = 1; pthread_cond_signal(&c); pthread_mutex_unlock(&m); return a; }
static void *spare(void *a) { spare_part(); return a; }
int main(int n, char **v) {
  pthread_t t;
  if (n > 1 && !strcmp(v[1], "alone")) { pthread_create(&t, 0, spare, 0); usleep(400000); return 0; }
  pthread_create(&t, 0, worker, 0); pthread_detach(t);
  pthread_mutex_lock(&m); while (!done) pthread_cond_wait(&c, &m); pthread_mutex_unlock(&m); return 0;
}
