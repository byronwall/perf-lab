/* The main queue runs six clicks, 60 ms apart. Each one gives its work to another queue, which reports back to the main queue. */
#include <CoreFoundation/CoreFoundation.h>
#include <dispatch/dispatch.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
static volatile uint64_t sink; static int shown;
__attribute__((noinline)) static void slow_part(void) { uint64_t end = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + 30000000ull; while (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < end) sink++; }
static void done(void *x) { (void)x; if (++shown == 6) exit(0); }
static void job(void *x) { slow_part(); dispatch_async_f(dispatch_get_main_queue(), x, done); }
static void click(CFRunLoopTimerRef t, void *x) { (void)t; dispatch_async_f(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), x, job); }
int main(void) {
  CFRunLoopAddTimer(CFRunLoopGetMain(), CFRunLoopTimerCreate(0, CFAbsoluteTimeGetCurrent() + 0.06, 0.06, 0, 0, click, 0), kCFRunLoopCommonModes);
  CFRunLoopRun();
}
