/* A stack sampler for any arm64 macOS program. It runs inside the program it measures. It samples every thread, also one that waits:
   src/native.ts turns the samples with no CPU into waits, and builds and loads this file. From the perfly skill (stacksampler.c).

   Use:    DYLD_INSERT_LIBRARIES=<library> STACKS_OUT=<folder> [STACKS_US=1000] <command>

   Why inside: macOS lets only root read another process, and py-spy, Instruments and `sample` either need that or
   see no Python names. Child processes inherit both variables, so workers are measured too; a forked child starts
   its own sampler. Programs that Apple signs (git, sh) drop DYLD variables and are not measured.

   Each tick, for each thread but its own: suspend it, read its registers and its CPU time, walk the frame pointers,
   walk CPython's own frame list (through _Py_DebugOffsets, 3.14 and 3.15), resume it. The weight of a sample is the CPU time
   the thread used since the last sample, so the weights add up to the CPU time of the thread.

   The program must run as it does without the sampler. So the sampler holds no file descriptor, takes no signal, holds no lock during a fork, keeps errno,
   reads other stacks only where memory is mapped, and ends when it is the last thread.

   Output: <folder>/<pid>.txt, or <pid>-<n>.txt after an exec, one line per record. All times are CLOCK_UPTIME_RAW nanoseconds. V8 uses
   the same clock, so its samples line up. The file is larger than its text: the text ends at the first zero byte.
     P <time> <pid> <parent pid> <program>     the sampler started
     I <load address, hex> <path>              a loaded image, to name addresses later
     C <id> <first line> <name>\t<file>        a Python code object
     E <time> <microseconds since the Unix epoch at that time>
     N <address, hex> <name>                   one of the 6 innermost functions of a sample, by dladdr: it says what a thread waits for
     T <thread id> <pthread, hex>              the first thread: main, or the one that called fork
     A <time> <pthread, hex>                   a thread was made
     B <time> <thread id> <pthread, hex>       a thread began
     X <time> <thread id>                      a thread ended
     S <time> <until> <thread id> <cpu us> <waits 0|1> <x1, hex> <native addresses, leaf first>|<python ids, leaf first; "-": C called Python here>
                                               x1: that register. In pthread_join it is an address in the pthread of the thread that it waits for
                                               until: the last tick that found the thread with the same stack and no more CPU
     M                                         more than MAX_THREADS threads lived at once, and some were not sampled
     F                                         the file is full, and the sampler stopped
     W                                         the program is not arm64, and nothing was sampled */
#include <errno.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <pthread.h>
#include <pthread/introspection.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* A file for this program. After an exec the pid is the same, so the next free name. Never an existing file: another program can still write to it. */
static int new_file(const char *dir) {
    char name[1200];
    int fd = -1;
    for (int i = 0; i < 1000 && fd < 0; i++) {
        snprintf(name, sizeof name, i ? "%s/%d-%d.txt" : "%s/%d.txt", dir, getpid(), i);
        fd = open(name, O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
        if (fd < 0 && errno != EEXIST) return -1;
    }
    return fd;
}

#ifdef __arm64__
#define MAX_NATIVE 160
#define MAX_PY 160
#ifndef MAX_THREADS
#define MAX_THREADS 1024 /* a test build sets less */
#endif
#define FRESH 4096
#define CODES 16384 /* power of two */

static useconds_t tick_us = 1000;
static mach_port_t me;

static uint64_t now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

/* ---- Output: a file mapped into memory ----
   The sampler must not write to a descriptor: the program can close every number above 2 and open its own file, which then gets the
   same number, also between a check and the write. So the file is opened, mapped and closed before the code of the program runs (in the
   constructor, or in a forked child while it has one thread). From then on a write is a store to memory that is ours. */
static char *map;
static size_t size;
static _Atomic size_t end;
static pid_t owner; /* a child made with vfork or a bare system call shares or copies this memory, and must not write */

static char *emit(const char *s, size_t n) {
    if (!map || getpid() != owner) return NULL;
    size_t at = atomic_fetch_add(&end, n);
    if (at + n > size - 64) { if (at <= size - 64) memcpy(map + at, "F\n", 2); return NULL; }
    memcpy(map + at, s, n);
    return map + at;
}
static int full(void) { return atomic_load(&end) > size - 64; }

static char line[8192]; /* of the sampler thread, and of begin() before that thread is there */
static size_t used;
#define PUT(...) do { if (used < sizeof line) used += (size_t)snprintf(line + used, sizeof line - used, __VA_ARGS__); } while (0)
static char *send_line(void) { char *at = used < sizeof line ? emit(line, used) : NULL; used = 0; return at; }

static int map_file(const char *dir) {
    struct statfs fs;
    struct rlimit most;
    map = NULL;
    int fd = new_file(dir);
    if (fd < 0) return 0;
    /* APFS gives a file its blocks when they are written, so a large size costs nothing. Other file systems can write it all. */
    size = 64u << 20;
    if (!fstatfs(fd, &fs)) {
        uint64_t half = (uint64_t)fs.f_bavail * fs.f_bsize / 2;
        if (!strcmp(fs.f_fstypename, "apfs")) size = 4ull << 30;
        if (half < size) size = (size_t)half;
    }
    /* A file over the limit of the program would send it SIGXFSZ. */
    if (!getrlimit(RLIMIT_FSIZE, &most) && most.rlim_cur < size) size = (size_t)most.rlim_cur;
    size &= ~(size_t)0xffff;
    if (size && !ftruncate(fd, (off_t)size)) {
        void *at = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
        if (at != MAP_FAILED) map = at;
    }
    close(fd);
    owner = getpid();
    atomic_store(&end, 0);
    return map != NULL;
}

/* ---- CPython's frame list ---- */
/* The part of _Py_DebugOffsets used here, by its place in pycore_debug_offsets.h; each entry is one uint64. The order
   changes between Python versions. For a new one, count the entries in that header and add a row. */
enum { O_VERSION = 1, O_INTERPRETERS = 5, O_INTERP_THREADS = 9, O_TS_NEXT = 24, O_TS_FRAME = 26 };
struct places { unsigned version; int ts_native_id, f_previous, f_executable, f_owner, code_filename, code_qualname, code_line, str_length, str_header; };
static const struct places known[] = {{0x030e, 28, 32, 33, 36, 40, 42, 44, 79, 80}, {0x030f, 31, 40, 41, 44, 48, 50, 52, 91, 92}};
static const struct places *at_;
static const uint64_t *offsets;
static size_t unicode_data; /* sizeof(PyASCIIObject) */
static uint64_t unicode_len;

/* A read that fails in place of crashing when the address is not mapped. */
static int peek(uint64_t from, void *to, size_t n) {
    vm_size_t got = 0;
    return from > 4096 && vm_read_overwrite(mach_task_self(), from, n, (vm_address_t)to, &got) == KERN_SUCCESS && got == n;
}
static uint64_t word(uint64_t at) { uint64_t v = 0; return peek(at, &v, 8) ? v : 0; }

static struct { uint64_t code, name, file; int line, id; } codes[CODES];
static int code_count;
static int fresh[FRESH], fresh_count; /* slots to describe after the threads run again */
static char fresh_text[FRESH][512];

static void text(uint64_t s, char *to, size_t cap) {
    uint64_t n = word(s + unicode_len);
    if (n >= cap) n = cap - 1;
    if (!peek(s + unicode_data, to, n)) n = 0;
    to[n] = 0;
    for (char *c = to; *c; c++) if (*c == '\n' || *c == '\t') *c = ' ';
}

/* The id of a code object. An address can be used again after an import, so the name and line are compared too. */
static int code_id(uint64_t code) {
    struct { uint64_t file, name; int line; } k;
    int line = 0;
    k.file = word(code + offsets[at_->code_filename]);
    k.name = word(code + offsets[at_->code_qualname]);
    if (!k.file || !k.name || !peek(code + offsets[at_->code_line], &line, 4)) return -1;
    for (size_t h = (code >> 4) & (CODES - 1), i = 0; i < CODES; i++, h = (h + 1) & (CODES - 1)) {
        if (codes[h].id && codes[h].code == code && codes[h].name == k.name && codes[h].file == k.file && codes[h].line == line) return codes[h].id;
        if (codes[h].id) continue;
        if (code_count >= CODES / 2 || fresh_count >= FRESH) return -1;
        codes[h].code = code; codes[h].name = k.name; codes[h].file = k.file; codes[h].line = line; codes[h].id = ++code_count;
        char *t = fresh_text[fresh_count];
        text(k.name, t, 200);
        strcat(t, "\t");
        text(k.file, t + strlen(t), 300);
        fresh[fresh_count++] = (int)h;
        return codes[h].id;
    }
    return -1;
}

static void find_python(void) {
    const uint64_t *r = dlsym(RTLD_DEFAULT, "_PyRuntime");
    if (!r || memcmp(r, "xdebugpy", 8)) return;
    for (size_t i = 0; i < sizeof known / sizeof *known; i++) if (known[i].version == r[O_VERSION] >> 16) at_ = &known[i];
    if (!at_) return;
    unicode_len = r[at_->str_length]; unicode_data = r[at_->str_header];
    offsets = r;
}

/* The python frames of thread `tid`, leaf first; 0 marks where C code called Python. */
static int python_stack(uint64_t tid, int is_only, int *ids) {
    if (!offsets) return 0;
    uint64_t interp = word((uint64_t)offsets + offsets[O_INTERPRETERS]);
    if (!interp) return 0;
    uint64_t ts = word(interp + offsets[O_INTERP_THREADS]);
    while (ts && word(ts + offsets[at_->ts_native_id]) != tid) {
        uint64_t next = word(ts + offsets[O_TS_NEXT]);
        if (!next && is_only) break;
        ts = next;
    }
    if (!ts) return 0;
    uint64_t frame = word(ts + offsets[O_TS_FRAME]);
    int n = 0;
    while (frame && n < MAX_PY) {
        unsigned char f[96];
        if (!peek(frame, f, sizeof f)) break;
        uint64_t code = *(uint64_t *)(f + offsets[at_->f_executable]) & ~(uint64_t)3;
        int owner = f[offsets[at_->f_owner]];
        ids[n++] = owner >= 3 ? 0 : code_id(code);
        frame = *(uint64_t *)(f + offsets[at_->f_previous]);
    }
    return n;
}

/* ---- One tick ---- */
static struct { uint64_t tid, cpu, stack; char *until; int seen; } last[MAX_THREADS];
static struct { uint64_t time, tid, cpu, arg; int waits, native, py, ids[MAX_PY]; uint64_t pcs[MAX_NATIVE]; } hit[MAX_THREADS];

/* The slot of each thread of this tick, or -1. The slots of threads that are gone are free before a new thread takes one: two ticks together can
   have more threads than the table. */
static int slot[MAX_THREADS];
static void slots(int hits) {
    int next = 0; /* threads keep their order from tick to tick, so the search starts after the slot of the thread before */
    for (int i = 0; i < hits; i++) {
        slot[i] = -1;
        for (int k = 0; k < MAX_THREADS && slot[i] < 0; k++) if (last[(next + k) % MAX_THREADS].tid == hit[i].tid) slot[i] = (next + k) % MAX_THREADS;
        if (slot[i] >= 0) { last[slot[i]].seen = 1; next = slot[i] + 1; }
    }
    for (int i = 0; i < MAX_THREADS; i++) { if (!last[i].seen) memset(&last[i], 0, sizeof *last); last[i].seen = 0; }
    for (int i = 0, at = 0; i < hits; i++) {
        if (slot[i] >= 0) continue;
        while (at < MAX_THREADS && last[at].tid) at++;
        if (at == MAX_THREADS) return; /* cannot be: a tick has at most MAX_THREADS threads. The caller leaves out a thread with no slot. */
        last[at].tid = hit[i].tid;
        slot[i] = at;
    }
}

/* Where the mapped memory around `sp` ends. This asks the kernel: the pthread of a thread that ends can be gone, and a coroutine has its own stack. */
static uint64_t stack_top(uint64_t sp) {
    mach_vm_address_t at = sp;
    mach_vm_size_t n = 0;
    vm_region_basic_info_data_64_t info;
    mach_msg_type_number_t c = VM_REGION_BASIC_INFO_COUNT_64;
    mach_port_t object = MACH_PORT_NULL;
    if (mach_vm_region(mach_task_self(), &at, &n, VM_REGION_BASIC_INFO_64, (vm_region_info_t)&info, &c, &object)) return 0;
    return at <= sp && (info.protection & VM_PROT_READ) ? at + n : 0;
}

#define NAMED 4096
static uint64_t named[NAMED];
static int many;
/* 0: no other thread is left. */
static int tick(void) {
    thread_act_array_t threads;
    mach_msg_type_number_t count;
    if (task_threads(mach_task_self(), &threads, &count)) return 1;
    if (!offsets) find_python();
    int hits = 0, skipped = 0;
    fresh_count = 0;
    for (unsigned i = 0; i < count; i++) {
        mach_port_t t = threads[i];
        if (t != me && hits == MAX_THREADS) skipped = 1;
        else if (t != me) {
            thread_identifier_info_data_t id;
            mach_msg_type_number_t n = THREAD_IDENTIFIER_INFO_COUNT;
            thread_basic_info_data_t b;
            mach_msg_type_number_t bn = THREAD_BASIC_INFO_COUNT;
            /* If it waits is asked before the suspend, which stops a thread that runs. One that is ready to run does not wait. */
            int waits = !thread_info(t, THREAD_BASIC_INFO, (thread_info_t)&b, &bn) && b.run_state != TH_STATE_RUNNING;
            if (!thread_info(t, THREAD_IDENTIFIER_INFO, (thread_info_t)&id, &n) && !thread_suspend(t)) {
                arm_thread_state64_t s;
                n = ARM_THREAD_STATE64_COUNT;
                kern_return_t ok = thread_get_state(t, ARM_THREAD_STATE64, (thread_state_t)&s, &n);
                n = THREAD_BASIC_INFO_COUNT;
                ok |= thread_info(t, THREAD_BASIC_INFO, (thread_info_t)&b, &n);
                if (!ok) {
                    __typeof__(hit[0]) *h = &hit[hits++];
                    h->time = now(); h->tid = id.thread_id; h->waits = waits; h->arg = s.__x[1];
                    h->cpu = (uint64_t)(b.user_time.seconds + b.system_time.seconds) * 1000000 + b.user_time.microseconds + b.system_time.microseconds;
                    h->native = 0;
                    h->pcs[h->native++] = arm_thread_state64_get_pc(s);
                    uint64_t lr = arm_thread_state64_get_lr(s) & 0x7fffffffffff, fp = arm_thread_state64_get_fp(s), sp = arm_thread_state64_get_sp(s);
                    uint64_t low = sp, top = sp > 4096 ? stack_top(sp) : 0; /* sp: 0 in a thread that has not run yet */
                    int first = 1;
                    while (low > 4096 && fp >= low && fp + 16 <= top && !(fp & 7) && h->native < MAX_NATIVE) {
                        uint64_t next = ((uint64_t *)fp)[0], ret = ((uint64_t *)fp)[1] & 0x7fffffffffff;
                        /* A leaf that made no frame of its own: its caller is only in the link register. */
                        if (first && lr != ret) h->pcs[h->native++] = lr | (1ull << 63);
                        first = 0;
                        if (!ret) break;
                        h->pcs[h->native++] = ret;
                        low = fp + 16;
                        fp = next;
                    }
                    h->py = python_stack(h->tid, count == 2, h->ids);
                }
                thread_resume(t);
            }
        }
        mach_port_deallocate(mach_task_self(), t);
    }
    vm_deallocate(mach_task_self(), (vm_address_t)threads, count * sizeof *threads);
    if (count == 1) return 0;
    for (int i = 0; i < fresh_count; i++) { PUT("C %d %d %s\n", codes[fresh[i]].id, codes[fresh[i]].line, fresh_text[i]); send_line(); }
    /* The names of the innermost functions, which say what a thread waits for. The threads run again, so dladdr is safe here.
       They come before the samples: the program can end at any time, and a sample with no name would be read as code. */
    for (int i = 0; i < hits; i++) for (int k = 0; k < hit[i].native && k < 6; k++) {
        uint64_t pc = hit[i].pcs[k] & 0x7fffffffffff; unsigned slot = (unsigned)((pc >> 2) * 2654435761u) % NAMED;
        if (named[slot] == pc) continue;
        named[slot] = pc; Dl_info d;
        if (dladdr((void *)pc, &d) && d.dli_sname) { PUT("N %llx %s\n", pc, d.dli_sname); send_line(); }
    }
    slots(hits);
    for (int i = 0; i < hits; i++) {
        int at = slot[i];
        if (at < 0) { skipped = 1; continue; }
        uint64_t cpu = hit[i].cpu - last[at].cpu, stack = 14695981039346656037ull;
        for (int k = 0; k < hit[i].native; k++) stack = (stack ^ hit[i].pcs[k]) * 1099511628211ull;
        for (int k = 0; k < hit[i].py; k++) stack = (stack ^ (uint64_t)hit[i].ids[k]) * 1099511628211ull;
        stack = (stack ^ (uint64_t)hit[i].waits) * 1099511628211ull;
        stack = (stack ^ hit[i].arg) * 1099511628211ull;
        last[at].cpu = hit[i].cpu;
        char until[24];
        snprintf(until, sizeof until, "%020llu", hit[i].time);
        /* A thread that still waits gives no new line, only a new time in its last one. So a long wait takes no space. */
        if (!cpu && last[at].until && last[at].stack == stack) { memcpy(last[at].until, until, 20); continue; }
        int head = snprintf(line, sizeof line, "S %llu ", hit[i].time);
        used = (size_t)head;
        PUT("%s %llu %llu %d %llx ", until, hit[i].tid, cpu, hit[i].waits, hit[i].arg);
        for (int k = 0; k < hit[i].native; k++) PUT(k ? ",%llx" : "%llx", hit[i].pcs[k]);
        PUT("|");
        for (int k = 0; k < hit[i].py; k++) if (hit[i].ids[k]) PUT(k ? ",%d" : "%d", hit[i].ids[k]); else PUT(k ? ",-" : "-");
        PUT("\n");
        char *to = send_line();
        last[at].until = to ? to + head : NULL;
        last[at].stack = stack;
    }
    if (skipped && !many) { many = 1; emit("M\n", 2); }
    return 1;
}

static pthread_mutex_t ticking = PTHREAD_MUTEX_INITIALIZER; /* held in a tick, and by a fork */
static void *loop(void *arg) {
    (void)arg;
    me = mach_thread_self();
    pthread_setname_np("stacksampler");
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
    uint64_t next = now();
    /* When main has called pthread_exit, the program ends with its last thread. That must not be this one, so it ends too. */
    for (;;) {
        pthread_mutex_lock(&ticking);
        int more = tick() && !full();
        pthread_mutex_unlock(&ticking);
        if (!more) break;
        next += tick_us * 1000ull;
        uint64_t t = now();
        if (next > t) usleep((useconds_t)((next - t) / 1000)); else next = t;
    }
    return NULL;
}

/* image() and thread_event() run in threads of the program, also while the sampler writes: each writes one whole line and keeps errno. */
static void image(const struct mach_header *h, intptr_t slide) {
    (void)slide;
    Dl_info d;
    char l[1200];
    int e = errno;
    if (map && dladdr(h, &d)) {
        int n = snprintf(l, sizeof l, "I %llx %s\n", (uint64_t)h, d.dli_fname);
        if (n > 0 && n < (int)sizeof l) emit(l, (size_t)n);
    }
    errno = e;
}

static pthread_introspection_hook_t before;
/* This also runs in the first moment of a forked child, where a lock of libc can still belong to a thread that is not there, and the kernel
   library stops a program that takes such a lock. So it calls nothing that takes a lock: no snprintf. */
static void thread_event(unsigned event, pthread_t t, void *at, size_t n) {
    char what = event == PTHREAD_INTROSPECTION_THREAD_CREATE ? 'A' : event == PTHREAD_INTROSPECTION_THREAD_START ? 'B' : event == PTHREAD_INTROSPECTION_THREAD_TERMINATE ? 'X' : 0;
    if (what && map && getpid() == owner) {
        int e = errno;
        uint64_t id = 0, v;
        char l[96], *c = l + sizeof l; /* the line is written from its end */
        *--c = '\n';
        if (what != 'X') { v = (uint64_t)t; do *--c = "0123456789abcdef"[v & 15]; while (v >>= 4); *--c = ' '; }
        if (what != 'A') { pthread_threadid_np(NULL, &id); v = id; do *--c = (char)('0' + v % 10); while (v /= 10); *--c = ' '; }
        v = now(); do *--c = (char)('0' + v % 10); while (v /= 10); *--c = ' ';
        *--c = what;
        emit(c, (size_t)(l + sizeof l - c));
        errno = e;
    }
    if (before) before(event, t, at, n);
}

/* A fork copies the locks as they are. If our thread held one of libc or dyld at that moment, nothing in the child could take it, and the child
   would stop at its next printf. So a fork waits until our thread is between two ticks. */
static void before_fork(void) { pthread_mutex_lock(&ticking); __asm__(""); } /* no tail call: src/native.ts looks for this frame, so that the wait is not called a lock of the program */
static void parent_forked(void) { pthread_mutex_unlock(&ticking); }

static void begin(void) {
    const char *dir = getenv("STACKS_OUT");
    map = NULL;
    if (!dir || !map_file(dir)) return;
    if (getenv("STACKS_US")) tick_us = (useconds_t)atoi(getenv("STACKS_US"));
    used = 0;
    many = 0;
    memset(last, 0, sizeof last);
    memset(named, 0, sizeof named); /* a forked child has a file of its own, which needs the names again */
    PUT("P %llu %d %d %s\n", now(), getpid(), getppid(), getprogname());
    PUT("E %llu %llu\n", now(), clock_gettime_nsec_np(CLOCK_REALTIME) / 1000);
    uint64_t id = 0;
    pthread_threadid_np(NULL, &id);
    PUT("T %llu %llx\n", id, (uint64_t)pthread_self());
    send_line();
    /* A new thread has the signal mask of the one that makes it. Ours blocks every signal, or a SIGTERM that the program blocks, to take it
       with sigwait, would come to our thread and kill the program. */
    sigset_t all, old;
    pthread_t t;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &old);
    if (!pthread_create(&t, NULL, loop, NULL)) pthread_detach(t);
    pthread_sigmask(SIG_SETMASK, &old, NULL);
}

static void after_fork(void) {
    int e = errno;
    pthread_mutex_init(&ticking, NULL);
    if (map) munmap(map, size); /* the file of the parent, which still writes to it */
    code_count = 0;
    memset(codes, 0, sizeof codes);
    begin();
    for (uint32_t i = 0; i < _dyld_image_count(); i++) image(_dyld_get_image_header(i), 0);
    errno = e;
}

__attribute__((constructor)) static void start(void) {
    int e = errno;
    begin();
    if (map) {
        _dyld_register_func_for_add_image(image);
        before = pthread_introspection_hook_install(thread_event);
        pthread_atfork(before_fork, parent_forked, after_fork);
    }
    errno = e;
}
#else
/* An Intel program stops at its start when it cannot load an inserted library. So this file is also built for Intel, where it only leaves a note. */
__attribute__((constructor)) static void start(void) {
    const char *dir = getenv("STACKS_OUT");
    int e = errno;
    int fd = dir ? new_file(dir) : -1;
    if (fd >= 0) {
        char l[1200];
        struct rlimit most;
        int n = snprintf(l, sizeof l, "P %llu %d %d %s\nW\n", clock_gettime_nsec_np(CLOCK_UPTIME_RAW), getpid(), getppid(), getprogname());
        /* More than the limit of the program would send it SIGXFSZ. Then the file stays empty. */
        if (n < (int)sizeof l && !getrlimit(RLIMIT_FSIZE, &most) && most.rlim_cur >= (rlim_t)n) (void)!write(fd, l, (size_t)n);
        close(fd);
    }
    errno = e;
}
#endif
