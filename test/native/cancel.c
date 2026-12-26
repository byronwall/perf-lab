/* A thread waits for a worker that sleeps 300 ms. It is cancelled after 50 ms, and the worker goes on. */
#include <pthread.h>
#include <unistd.h>
static pthread_t w, j;
static void *work(void *a) { usleep(300000); return a; }
static void *waiter(void *a) { pthread_join(w, 0); return a; }
static void *deadline(void *a) { usleep(50000); pthread_cancel(j); return a; }
int main(void) {
  pthread_t d; pthread_create(&w, 0, work, 0); pthread_create(&j, 0, waiter, 0); pthread_create(&d, 0, deadline, 0);
  pthread_join(j, 0); usleep(350000); return 0;
}
