/* Orders in which a wrong thread can look like the one that ended a wait. The first argument says which.
   queue: main waits for a job that thread A gives to a queue after needed_part. Thread B gives empty jobs to another queue all the time.
   early: the worker is busy with needed_part before main begins to wait for it.
   jobs:  main waits twice at one place, for one worker after the other.
   first: a second thread signals too, just after the signal that ended the wait.
   timer: two timers, and main sleeps and then waits for the second. Only a guess says that the first one, with the same function, is needed.
   poll:  the worker looks for the work of main again and again, with a sleep in between. */
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static dispatch_semaphore_t done; static _Atomic int stop; static volatile uint64_t sink; static pthread_t t;
static void busy(int ms) { uint64_t end = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + ms * 1000000ull; while (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < end) sink++; }
__attribute__((noinline)) static void needed_part(void) { busy(150); sink++; }
__attribute__((noinline)) static void second_part(void) { busy(150); sink++; }
__attribute__((noinline)) static void own_part(void) { busy(140); sink++; }
__attribute__((noinline)) static void chatter(void) { busy(1); sink++; }
static void nothing(void *x) { (void)x; }
static void job(void *x) { (void)x; second_part(); dispatch_semaphore_signal(done); }
static void *a(void *x) { needed_part(); dispatch_async_f(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), 0, job); return x; }
static void *b(void *x) { while (!stop) { chatter(); dispatch_async_f(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), 0, nothing); } return x; }
static void *early(void *x) { needed_part(); second_part(); dispatch_semaphore_signal(done); return x; }
static void *one(void *x) { needed_part(); dispatch_semaphore_signal(done); return x; }
static void *two(void *x) { second_part(); dispatch_semaphore_signal(done); return x; }
static _Atomic int ready;
static semaphore_t raw; // each signal of a Mach semaphore calls the kernel, also when nobody waits
static void *both(void *x) { needed_part(); semaphore_signal(raw); ready = 1; return x; }
static void *late(void *x) { while (!ready) sink++; semaphore_signal(raw); return x; }
static void *poll_it(void *x) { while (!ready) usleep(5000); second_part(); dispatch_semaphore_signal(done); return x; }
static void tick(void *x) { needed_part(); if (x) dispatch_semaphore_signal(done); }
static void after(int ms, void *x) { dispatch_after_f(dispatch_time(DISPATCH_TIME_NOW, ms * 1000000ll), dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), x, tick); }
static void start(void *(*f)(void *)) { pthread_create(&t, 0, f, 0); pthread_detach(t); }
static void await_job(void) { dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER); }
int main(int n, char **v) {
  if (n < 2) return 2;
  done = dispatch_semaphore_create(0);
  if (!strcmp(v[1], "queue")) { start(b); start(a); await_job(); stop = 1; }
  else if (!strcmp(v[1], "early")) { start(early); own_part(); await_job(); }
  else if (!strcmp(v[1], "first")) { semaphore_create(mach_task_self(), &raw, SYNC_POLICY_FIFO, 0); start(late); start(both); semaphore_wait(raw); own_part(); }
  else if (!strcmp(v[1], "timer")) { after(200, 0); after(400, &done); usleep(560000); await_job(); }
  else if (!strcmp(v[1], "poll")) { start(poll_it); needed_part(); ready = 1; await_job(); }
  else { start(one); await_job(); start(two); await_job(); }
  return 0;
}
