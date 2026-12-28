// A timer on a dispatch queue. `ticks`: main ends in dispatch_main, so each tick is an event. `ticks net`: main waits, and each tick also starts a request.
// The wait before a tick is the timer then, not the network, though the same thread of the pool can go on with the request.
#import <Foundation/Foundation.h>
static volatile double sink;
__attribute__((noinline)) void redraw(int ms) { double t = CFAbsoluteTimeGetCurrent(); while (CFAbsoluteTimeGetCurrent() - t < ms / 1e3) for (int i = 0; i < 1000; i++) sink += i * 0.5; }
int main(int argc, char **argv) { @autoreleasepool {
  int net = argc > 1; __block int n = 0; dispatch_semaphore_t done = dispatch_semaphore_create(0);
  dispatch_source_t t = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_queue_create("tick", 0));
  dispatch_source_set_timer(t, dispatch_time(0, 100000000), 100000000, 0);
  dispatch_source_set_event_handler(t, ^{
    redraw(20); if (net) [[[NSURLSession sharedSession] dataTaskWithURL:[NSURL URLWithString:@"http://127.0.0.1:9/"] completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {}] resume];
    if (++n == 4) { if (net) dispatch_semaphore_signal(done); else exit(0); } });
  dispatch_resume(t); if (!net) dispatch_main(); dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
} }
