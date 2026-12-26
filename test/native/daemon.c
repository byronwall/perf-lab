/* A daemon that closes every descriptor it inherited, writes 5 records of 9 bytes to a data file, and gets a SIGTERM meanwhile, which it
   blocks and takes at the end with sigwait. Without a recorder it prints "clean shutdown" and exits with 0. ./daemon FILE */
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
  sigset_t s; int got; sigemptyset(&s); sigaddset(&s, SIGTERM); pthread_sigmask(SIG_BLOCK, &s, 0);
  for (int fd = 3; fd < 256; fd++) close(fd);
  int fd = open(argv[argc - 1], O_CREAT | O_TRUNC | O_WRONLY, 0644);
  if (!fork()) { usleep(50000); kill(getppid(), SIGTERM); _exit(0); }
  for (int i = 0; i < 5; i++) { char l[40]; (void)!write(fd, l, (size_t)snprintf(l, sizeof l, "record %d\n", i)); usleep(30000); }
  close(fd); sigwait(&s, &got); printf("clean shutdown\n"); return 0;
}
